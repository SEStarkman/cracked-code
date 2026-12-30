import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fitContext } from "../server/context.mjs";
async function runtime(check) {
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const b of req) raw += b;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/props")
      res.end(JSON.stringify({ default_generation_settings: { n_ctx: 8192 } }));
    else if (req.url === "/apply-template")
      res.end(
        JSON.stringify({
          prompt: JSON.stringify({
            messages: body.messages,
            tools: body.tools,
          }),
        }),
      );
    else if (req.url === "/tokenize")
      res.end(JSON.stringify({ tokens: Array(body.content.length).fill(1) }));
    else {
      res.writeHead(404);
      res.end("{}");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await check("http://127.0.0.1:" + server.address().port);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
test("token budget reserves output, preserves current request and complete tool pairs, and never mutates saved history", async () => {
  await runtime(async (endpoint) => {
    const messages = [
      { role: "system", content: "system" },
      { role: "user", content: "Original project goal" },
    ];
    for (let i = 0; i < 12; i++)
      messages.push(
        { role: "user", content: "old".repeat(500) },
        { role: "assistant", content: "reply".repeat(200) },
      );
    messages.push(
      { role: "user", content: "Current request" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "read-id",
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "read-id",
        content: "latest file contents",
      },
    );
    const copy = JSON.stringify(messages);
    const b = await fitContext(
      endpoint,
      messages,
      [{ function: { name: "read_file" } }],
      new AbortController().signal,
      4096,
    );
    assert.equal(JSON.stringify(messages), copy);
    assert.ok(b.removedMessages > 0);
    assert.ok(
      b.messages.some((m) =>
        m.content?.includes("Earlier conversation excerpts"),
      ),
    );
    assert.equal(
      b.inputTokens,
      JSON.stringify({
        messages: b.messages,
        tools: [{ function: { name: "read_file" } }],
      }).length,
    );
    assert.ok(b.inputTokens + b.outputTokens + 128 <= 8192);
    assert.equal(b.outputTokens, 4096);
    assert.ok(b.messages.some((m) => m.content === "Original project goal"));
    assert.ok(b.messages.some((m) => m.content === "Current request"));
    assert.ok(b.messages.some((m) => m.tool_calls?.[0].id === "read-id"));
    assert.ok(b.messages.some((m) => m.tool_call_id === "read-id"));
  });
});
test("an oversized current request cannot be silently truncated", async () => {
  await runtime(async (endpoint) => {
    await assert.rejects(
      fitContext(
        endpoint,
        [
          { role: "system", content: "system" },
          { role: "user", content: "x".repeat(9000) },
        ],
        [],
        new AbortController().signal,
        4096,
      ),
      /saved history is unchanged/,
    );
  });
});

test("recovery preserves the real follow-up request and primary documents over unrelated searches", async () => {
  await runtime(async (endpoint) => {
    const request = {
      role: "user",
      content:
        "Verify webOS 26 Developer Mode, not the earlier layout question",
    };
    const messages = [
      { role: "system", content: "system" },
      { role: "user", content: "Original home layout question" },
    ];
    for (let n = 0; n < 8; n++)
      messages.push(
        { role: "user", content: "old context ".repeat(200) },
        { role: "assistant", content: "old answer ".repeat(100) },
      );
    messages.push(request);
    for (const [id, url] of [
      ["a", "https://lg.test/developer"],
      ["b", "https://lg.test/home"],
    ])
      messages.push(
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id,
              function: {
                name: "read_document",
                arguments: JSON.stringify({ url }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({ url, text: "Verified source ".repeat(50) }),
        },
      );
    messages.push(
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "search", function: { name: "search_web", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "search", content: "Unrelated results" },
      {
        role: "user",
        content: "Recent tools are repeating. Try another approach.",
      },
    );
    const b = await fitContext(
      endpoint,
      messages,
      [],
      new AbortController().signal,
      4096,
      { currentUser: request },
    );
    assert.ok(b.removedMessages > 0);
    assert.ok(b.messages.includes(request));
    assert.ok(b.messages.some((m) => m.tool_call_id === "a"));
    assert.ok(b.messages.some((m) => m.tool_call_id === "b"));
    assert.ok(b.inputTokens + b.outputTokens + 128 <= 8192);
  });
});

test("large evidence sets reduce output or evict whole older pairs without losing the current request", async () => {
  await runtime(async (endpoint) => {
    const request = { role: "user", content: "Current exact TV question" };
    const messages = [{ role: "system", content: "system" }, request];
    for (let n = 0; n < 3; n++)
      messages.push(
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: String(n),
              function: {
                name: "read_document",
                arguments: JSON.stringify({ url: "https://docs.test/" + n }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: String(n),
          content: JSON.stringify({ text: "x".repeat(5000) }),
        },
      );
    const b = await fitContext(
      endpoint,
      messages,
      [],
      new AbortController().signal,
      4096,
      { currentUser: request },
    );
    assert.ok(b.messages.includes(request));
    assert.ok(b.outputTokens >= 512);
    assert.ok(b.inputTokens + b.outputTokens + 128 <= 8192);
    for (const m of b.messages.filter((m) => m.role === "tool"))
      assert.ok(
        b.messages.some((a) =>
          a.tool_calls?.some((c) => c.id === m.tool_call_id),
        ),
      );
  });
});

// A vision message can begin a conversation; only screenshot results after a tool
// call should be grouped with that call for history compaction.
test("first-message image context is budgeted without requiring a preceding tool", async () => {
  await runtime(async (endpoint) => {
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: "Describe this image" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,fixture" },
          },
        ],
      },
    ];
    const result = await fitContext(
      endpoint,
      messages,
      [],
      new AbortController().signal,
      512,
    );
    assert.deepEqual(result.messages, messages);
    assert.ok(result.inputTokens >= 2048);
  });
});

test("fitting uses available tokens beyond 40 messages and honors runtime limits", async () => {
  await runtime(async (endpoint) => {
    const messages = Array.from({ length: 60 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: "saved message " + i,
    }));
    const signal = new AbortController().signal;
    const all = await fitContext(endpoint, messages, [], signal, 4096);
    assert.equal(all.removedMessages, 0);
    assert.deepEqual(all.messages, messages);
    const limited = await fitContext(endpoint, messages, [], signal, 1024, {
      contextTokens: 2048,
    });
    assert.ok(limited.removedMessages > 0);
    assert.ok(limited.inputTokens + limited.outputTokens + 128 <= 2048);
    assert.ok(limited.messages.includes(messages[58]));
  });
});

test("a large earlier goal cannot permanently block follow-ups", async () => {
  await runtime(async (endpoint) => {
    const messages = [
      { role: "user", content: "first goal " + "x".repeat(10000) },
      { role: "assistant", content: "prior reply" },
      { role: "user", content: "next step" },
    ];
    const budget = await fitContext(
      endpoint,
      messages,
      [],
      new AbortController().signal,
      4096,
    );
    assert.ok(budget.messages.includes(messages[2]));
    assert.match(JSON.stringify(budget.messages), /first goal/);
    assert.equal(messages[0].content.length, 10011);
  });
});

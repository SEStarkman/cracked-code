import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { completion } from "../server/completion.mjs";
const tools = [
  {
    type: "function",
    function: {
      name: "propose_file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
];
const chunk = (delta = {}, finish_reason = null) =>
  "data: " + JSON.stringify({ choices: [{ delta, finish_reason }] }) + "\n\n";
const call = (args) =>
  chunk({
    tool_calls: [
      {
        index: 0,
        id: "test-call",
        function: { name: "propose_file", arguments: args },
      },
    ],
  });
const valid =
  call(
    JSON.stringify({
      path: "index.html",
      content: '<!DOCTYPE html>\n<html lang="en">雪</html>',
    }),
  ) +
  chunk({}, "tool_calls") +
  "data: [DONE]\n\n";
async function runtime(fn, check) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const b of req) text += b;
    requests.push(text ? JSON.parse(text) : {});
    fn(req, res, requests.length, requests.at(-1));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await check("http://127.0.0.1:" + server.address().port, requests);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
function stream(res, body) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(body);
}
// Simulate both GGUF and MLX template metadata without depending on a model name.
async function templatedChat(template, reject = () => {}) {
  const formats = [],
    generations = [],
    budgets = [];
  await runtime(
    (req, res, n, body) => {
      if (req.url === "/props")
        return res.end(
          JSON.stringify({
            default_generation_settings: { n_ctx: 8192 },
            chat_template: template,
          }),
        );
      if (req.url === "/tokenize")
        return res.end(
          JSON.stringify({ tokens: Array(body.content.length).fill(1) }),
        );
      const format = req.url === "/apply-template";
      const options = body.chat_template_kwargs;
      (format ? formats : generations).push(options);
      const message = reject(req.url, options);
      if (message) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: { message } }));
      }
      if (format)
        return res.end(
          JSON.stringify({
            prompt: options ? "short" : "a longer default prompt",
          }),
        );
      stream(res, chunk({ content: "ok" }) + chunk({}, "stop"));
    },
    async (endpoint) => {
      const reply = await completion(
        endpoint,
        [{ role: "user", content: "hello" }],
        tools,
        new AbortController().signal,
        () => {},
        undefined,
        { fitContext: true, onBudget: (b) => budgets.push(b) },
      );
      assert.equal(reply.content, "ok");
    },
  );
  assert.equal(budgets.length, 1);
  assert.ok(!("templateKwargs" in budgets[0]));
  return { formats, generations, inputTokens: budgets[0].inputTokens };
}

test("measurement and generation use one compatible reasoning control or the template defaults", async () => {
  for (const [template, expected] of [
    [
      "{% if not enable_thinking and reasoning_effort == 'low' %}",
      { enable_thinking: false },
    ],
    [
      "{% if reasoning_effort in ['high', 'low'] %}",
      { reasoning_effort: "low" },
    ],
    [
      {
        default: "{{ messages }}",
        tool_use: "{% if reasoning_effort == 'off' %}",
      },
      { reasoning_effort: "off" },
    ],
    [
      "{% set effort_map = { 'low': 0.2, 'high': 0.9 } %}{{ effort_map[reasoning_effort] }}",
      { reasoning_effort: "low" },
    ],
    ["{% set tools_mode = 'off' %}{{ reasoning_effort }}", undefined],
    ["{{ future_reasoning_setting }}", undefined],
    [undefined, undefined],
  ]) {
    const { formats, generations } = await templatedChat(template);
    assert.deepEqual(formats, [expected]);
    assert.deepEqual(generations, formats);
  }
});

test("a rejected reasoning option falls back once and counts the actual default prompt before streaming", async () => {
  for (const route of ["/apply-template", "/v1/chat/completions"]) {
    const option = { enable_thinking: false };
    const result = await templatedChat(
      "{{ enable_thinking }}",
      (url, kwargs) =>
        url === route && kwargs
          ? "Jinja Exception: Conflicting thinking settings"
          : undefined,
    );
    assert.deepEqual(result.formats, [option, undefined]);
    assert.deepEqual(
      result.generations,
      route === "/apply-template" ? [undefined] : [option, undefined],
    );
    assert.equal(result.inputTokens, "a longer default prompt".length);
  }
});

test("template errors stay private and only a reasoning rejection gets one retry", async () => {
  for (const [message, expected] of [
    ["enable_thinking is invalid", 2],
    ["user roles out of order", 1],
  ]) {
    let count = 0;
    await assert.rejects(
      templatedChat("{{ enable_thinking }}", () => {
        count++;
        return message + " PRIVATEDETAIL";
      }),
      (e) =>
        e.message.includes("chat template") &&
        !e.message.includes("PRIVATEDETAIL"),
    );
    assert.equal(count, expected);
  }
});

test("runtime parser 500 is retried once; quotes and newlines survive intact", async () => {
  await runtime(
    (req, res, n) => {
      if (n === 1) {
        res.writeHead(500);
        res.end(
          JSON.stringify({
            error: {
              message:
                "Failed to parse tool call arguments as JSON: missing closing quote",
            },
          }),
        );
      } else stream(res, valid);
    },
    async (endpoint, requests) => {
      let resets = 0;
      const result = await completion(
        endpoint,
        [{ role: "user", content: "Create a file" }],
        tools,
        new AbortController().signal,
        () => {},
        () => resets++,
      );
      assert.equal(resets, 1);
      assert.equal(requests.length, 2);
      assert.equal(requests[1].parallel_tool_calls, false);
      assert.ok(requests[1].max_tokens > requests[0].max_tokens);
      assert.equal(
        JSON.parse(result.tool_calls[0].function.arguments).content,
        '<!DOCTYPE html>\n<html lang="en">雪</html>',
      );
    },
  );
});
test("streamed runtime errors, malformed args, invalid schemas and truncated streams fail closed after bounded retry", async () => {
  for (const body of [
    "data: " +
      JSON.stringify({
        error: { message: "Failed to parse tool call arguments as JSON" },
      }) +
      "\n\n",
    call('{"path":"index.html","content":"unfinished') +
      chunk({}, "tool_calls"),
    call('{"path":"index.html","content":42}') + chunk({}, "tool_calls"),
    call('{"path":"index.html","content":"partial"}') + chunk({}, "length"),
    call('{"path":"index.html","content":"partial"}'),
    "data: {broken}\n\n",
  ])
    await runtime(
      (req, res) => stream(res, body),
      async (endpoint, requests) => {
        await assert.rejects(
          completion(
            endpoint,
            [],
            tools,
            new AbortController().signal,
            () => {},
          ),
        );
        assert.equal(requests.length, 2);
      },
    );
});
test("valid earlier tool cannot escape an invalid call in the same response", async () => {
  const body =
    valid.replace("data: [DONE]\n\n", "") +
    chunk({
      tool_calls: [
        {
          index: 1,
          id: "bad",
          function: {
            name: "run_command",
            arguments: '{"command":"echo bad"}',
          },
        },
      ],
    });
  await runtime(
    (req, res) => stream(res, body),
    async (endpoint) => {
      await assert.rejects(
        completion(endpoint, [], tools, new AbortController().signal, () => {}),
        /invalid tool/,
      );
    },
  );
});
test("context errors are actionable and do not retry or leak raw runtime details", async () => {
  await runtime(
    (req, res) => {
      res.writeHead(400);
      res.end(
        JSON.stringify({
          error: { message: "prompt exceeds context size PRIVATEDETAIL" },
        }),
      );
    },
    async (endpoint, requests) => {
      await assert.rejects(
        completion(endpoint, [], tools, new AbortController().signal, () => {}),
        (e) =>
          e.message.includes("Start a new chat") &&
          !e.message.includes("PRIVATEDETAIL"),
      );
      assert.equal(requests.length, 1);
    },
  );
});
test("cancel during recovery prevents another request", async () => {
  await runtime(
    (req, res) => stream(res, chunk({}, "length")),
    async (endpoint, requests) => {
      const c = new AbortController();
      await assert.rejects(
        completion(
          endpoint,
          [],
          tools,
          c.signal,
          () => {},
          () => c.abort(),
        ),
        (e) => e.name === "AbortError",
      );
      assert.equal(requests.length, 1);
    },
  );
});
test("SSE fragmented across UTF-8 bytes preserves complete content", async () => {
  await runtime(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const byte of Buffer.from(valid)) res.write(Buffer.from([byte]));
      res.end();
    },
    async (endpoint) => {
      const r = await completion(
        endpoint,
        [],
        tools,
        new AbortController().signal,
        () => {},
      );
      assert.match(r.tool_calls[0].function.arguments, /雪/);
    },
  );
});
test("oversized whole-file call retries using the chunk tool without executing truncated arguments", async () => {
  const chunkTool = {
    type: "function",
    function: {
      name: "propose_file_chunk",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          index: { type: "integer" },
          content: { type: "string" },
          final: { type: "boolean" },
        },
        required: ["path", "index", "content", "final"],
      },
    },
  };
  await runtime(
    (req, res, n) =>
      stream(
        res,
        n === 1
          ? call('{"path":"index.html","content":"unfinished') +
              chunk({}, "length")
          : chunk({
              tool_calls: [
                {
                  index: 0,
                  id: "chunk-id",
                  function: {
                    name: "propose_file_chunk",
                    arguments: JSON.stringify({
                      path: "index.html",
                      index: 0,
                      content: "<html>",
                      final: false,
                    }),
                  },
                },
              ],
            }) + chunk({}, "tool_calls"),
      ),
    async (endpoint, requests) => {
      let retry;
      const r = await completion(
        endpoint,
        [],
        [...tools, chunkTool],
        new AbortController().signal,
        () => {},
        (v) => (retry = v),
      );
      assert.equal(retry.chunked, true);
      assert.equal(requests[1].tool_choice.function.name, "propose_file_chunk");
      assert.equal(r.tool_calls[0].function.name, "propose_file_chunk");
      assert.equal(JSON.parse(r.tool_calls[0].function.arguments).index, 0);
    },
  );
});

test("final synthesis omits tool schemas and tool choice from the runtime request", async () => {
  await runtime(
    (req, res) =>
      stream(res, chunk({ content: "Observed findings" }) + chunk({}, "stop")),
    async (endpoint, requests) => {
      const result = await completion(
        endpoint,
        [{ role: "user", content: "Summarize" }],
        [],
        new AbortController().signal,
        () => {},
        undefined,
        { temperature: 0, maxTokens: 128 },
      );
      assert.equal(result.content, "Observed findings");
      assert.equal(requests[0].temperature, 0);
      assert.equal(requests[0].max_tokens, 128);
      assert.equal(requests[0].tools, undefined);
      assert.equal(requests[0].tool_choice, undefined);
    },
  );
});

// Mock SSE. The total response exceeds the idle interval several times.
test("hidden generation, reasoning and tool fragments each keep an active request alive", async () => {
  await runtime(
    (_, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const parts = [
        ...[1, 2, 3, 4].map(
          (generated_tokens) =>
            "data: " + JSON.stringify({ generated_tokens }) + "\n\n",
        ),
        ...Array(4).fill(chunk({ reasoning_content: "thinking" })),
        call('{"path":"file",'),
        ...Array(4).fill(
          chunk({ tool_calls: [{ index: 0, function: { arguments: " " } }] }),
        ),
        chunk({
          tool_calls: [
            { index: 0, function: { arguments: '"content":"done"}' } },
          ],
        }) + chunk({}, "tool_calls"),
      ];
      const timer = setInterval(() => {
        if (parts.length) res.write(parts.shift());
        else res.end();
      }, 70);
      res.on("close", () => clearInterval(timer));
    },
    async (endpoint, requests) => {
      const events = [];
      const answer = await completion(
        endpoint,
        [],
        tools,
        new AbortController().signal,
        (e) => events.push(e),
        undefined,
        { idleMs: 300 },
      );
      assert.equal(requests.length, 1);
      assert.equal(
        JSON.parse(answer.tool_calls[0].function.arguments).content,
        "done",
      );
      assert.deepEqual(events, [{ type: "thinking" }]);
    },
  );
});
test("a stalled stream with keepalives and stale counters retries once and fails closed", async () => {
  await runtime(
    (_, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(call('{"path":'));
      const interval = setInterval(
        () => res.write(': ping\n\ndata: {"generated_tokens":1}\n\n' + chunk()),
        20,
      );
      res.on("close", () => clearInterval(interval));
    },
    async (endpoint, requests) => {
      const retries = [];
      await assert.rejects(
        completion(
          endpoint,
          [],
          tools,
          AbortSignal.timeout(3500),
          () => {},
          (e) => retries.push(e),
          { idleMs: 120 },
        ),
        { code: "STALLED" },
      );
      assert.equal(requests.length, 2);
      assert.equal(retries.length, 1);
      assert.equal(retries[0].reason, "STALLED");
    },
  );
});
test("user stop during hidden generation aborts immediately without retry", async () => {
  const ctrl = new AbortController();
  await runtime(
    (_, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"generated_tokens":2}\n\n');
    },
    async (endpoint, requests) => {
      await assert.rejects(
        completion(endpoint, [], tools, ctrl.signal, () => {}, undefined, {
          idleMs: 300,
          onProgress: () => ctrl.abort(),
        }),
        { name: "AbortError" },
      );
      assert.equal(requests.length, 1);
    },
  );
});

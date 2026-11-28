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
    requests.push(JSON.parse(text));
    fn(req, res, requests.length);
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
      );
      assert.equal(result.content, "Observed findings");
      assert.equal(requests[0].tools, undefined);
      assert.equal(requests[0].tool_choice, undefined);
    },
  );
});

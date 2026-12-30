import { fitContext, rejectsReasoning } from "./context.mjs";
import crypto from "node:crypto";
class ModelResponseError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}
function runtimeError(value) {
  const text =
    typeof value === "string"
      ? value
      : value?.message || "Unknown runtime error";
  if (/pars.*tool|tool.*pars|tool call arguments/i.test(text))
    return new ModelResponseError(
      "The local model generated an invalid tool call. Try a smaller edit or another model.",
      true,
    );
  if (/context|prompt.*(long|large)|exceed.*token/i.test(text))
    return new ModelResponseError(
      "This chat exceeds the model's context window. Start a new chat or use a smaller request.",
    );
  // Do not put generated source code, stack traces or an entire runtime JSON blob in the chat.
  return new ModelResponseError(
    "The local model could not complete the response. Check that it is loaded and try again.",
  );
}
function validateCalls(calls, tools) {
  if (calls.length > 5)
    throw new ModelResponseError(
      "The model returned too many tool calls.",
      true,
    );
  const ids = new Set();
  for (const call of calls) {
    const def = tools.find(
      (t) => t.function.name === call.function.name,
    )?.function;
    if (!def || ids.has(call.id))
      throw new ModelResponseError(
        "The model returned an invalid tool call.",
        true,
      );
    ids.add(call.id);
    let args;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      throw new ModelResponseError(
        "The model returned incomplete tool arguments.",
        true,
      );
    }
    if (!args || Array.isArray(args) || typeof args !== "object")
      throw new ModelResponseError(
        "The model returned invalid tool arguments.",
        true,
      );
    const schema = def.parameters;
    if (
      schema.required.some((key) => !Object.hasOwn(args, key)) ||
      Object.keys(args).some(
        (key) =>
          !schema.properties[key] ||
          (schema.properties[key].type === "integer"
            ? !Number.isInteger(args[key])
            : typeof args[key] !== schema.properties[key].type),
      )
    )
      throw new ModelResponseError(
        "The model returned invalid tool arguments.",
        true,
      );
  }
}
function watchProgress(signal, idleMs = 180_000) {
  const stalled = new AbortController();
  let timer;
  function arm(extra = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), idleMs + extra);
    timer.unref();
  }
  arm();
  return {
    signal: AbortSignal.any([signal, stalled.signal]),
    arm,
    refresh: () => timer.refresh(),
    stop: () => clearTimeout(timer),
  };
}

async function attempt(
  endpoint,
  messages,
  tools,
  watch,
  emit,
  retry,
  options,
  forcedChunk,
) {
  const requestSignal = watch.signal;
  let response;
  const { templateKwargs, ...budget } = options.fitContext
    ? await fitContext(
        endpoint,
        messages,
        tools,
        requestSignal,
        retry ? 6144 : 4096,
        {
          currentUser: options.currentUser,
          contextTokens: options.contextTokens,
          onMeasured: watch.refresh,
          useTemplateDefaults: options.useTemplateDefaults,
        },
      )
    : { messages, outputTokens: retry ? 6144 : 4096 };
  if (options.maxTokens !== undefined)
    budget.outputTokens = Math.min(options.maxTokens, budget.outputTokens);
  // Some backends do not stream prompt processing. Allow extra time for
  // large inputs until the first real progress event, then enforce idle time.
  watch.arm(Math.min(900_000, (budget.inputTokens || 0) * 10));
  let prefill = true;
  let processed = 0,
    generated = 0,
    lastReport = -Infinity;
  function progress(obj, delta) {
    const prompt =
      obj.prompt_tokens_processed ?? obj.prompt_progress?.processed;
    const output = obj.generated_tokens;
    const promptAdvanced =
      Number.isSafeInteger(prompt) &&
      prompt > processed &&
      prompt <= budget.inputTokens;
    const generatedMore =
      Number.isSafeInteger(output) &&
      output > generated &&
      output <= budget.outputTokens;
    const fragment =
      [delta.content, delta.reasoning_content, delta.reasoning].some(
        (v) => typeof v === "string" && v.length,
      ) ||
      delta.tool_calls?.some((t) => t.function?.name || t.function?.arguments);
    if (!promptAdvanced && !generatedMore && !fragment) return;
    if (prefill) {
      watch.arm();
      prefill = false;
    } else watch.refresh();
    if (generatedMore && !generated) lastReport = -Infinity;
    if (promptAdvanced) processed = prompt;
    if (generatedMore) generated = output;
    const now = performance.now();
    if ((promptAdvanced || generatedMore) && now - lastReport >= 500) {
      options.onProgress?.({ processed, generated });
      lastReport = now;
    }
  }
  try {
    response = await fetch(endpoint + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: budget.messages,
        tools: tools.length ? tools : undefined,
        tool_choice: !tools.length
          ? undefined
          : forcedChunk
            ? { type: "function", function: { name: "propose_file_chunk" } }
            : "auto",
        parallel_tool_calls: false,
        stream: true,
        return_progress: true,
        max_tokens: budget.outputTokens,
        temperature: retry ? 0 : (options.temperature ?? 0.2),
        chat_template_kwargs: templateKwargs,
      }),
      signal: requestSignal,
    });
  } catch (e) {
    if (requestSignal.aborted) throw e;
    throw new ModelResponseError(
      "Cannot reach the local model. Reload it from Models and try again.",
    );
  }
  if (!response.ok) {
    const text = await response.text();
    if (templateKwargs && rejectsReasoning(response.status, text)) {
      // Some servers validate options only at generation. Recount the prompt
      // before retrying once, and never replay a stream that already started.
      requestSignal.throwIfAborted();
      return attempt(
        endpoint,
        messages,
        tools,
        watch,
        emit,
        retry,
        { ...options, useTemplateDefaults: true },
        forcedChunk,
      );
    }
    let error;
    try {
      error = JSON.parse(text).error;
    } catch {}
    throw runtimeError(error || text);
  }
  if (!response.headers.get("content-type")?.includes("text/event-stream"))
    throw new ModelResponseError(
      "The local runtime returned an unexpected response.",
    );
  options.onBudget?.({ ...budget, messages: undefined });
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    content = "",
    finished = false,
    finishReason,
    thinking = false;
  const calls = new Map();
  function event(line) {
    if (!line.startsWith("data:")) return;
    const value = line.slice(5).trim();
    if (!value || value === "[DONE]") return;
    let obj;
    try {
      obj = JSON.parse(value);
    } catch {
      throw new ModelResponseError(
        "The model stream was interrupted. Please retry.",
        true,
      );
    }
    if (obj.error) throw runtimeError(obj.error);
    const choice = obj.choices?.[0];
    progress(obj, choice?.delta || {});
    if (!choice) return;
    if (choice.finish_reason) {
      finished = true;
      finishReason = choice.finish_reason;
    }
    const d = choice.delta || {};
    if (typeof d.content === "string") {
      content += d.content;
      emit({ type: "token", text: d.content });
    }
    if (d.reasoning_content && !thinking) {
      thinking = true;
      emit({ type: "thinking" });
    }
    for (const t of d.tool_calls || []) {
      if (!Number.isInteger(t.index) || t.index < 0 || t.index > 4)
        throw new ModelResponseError(
          "The model returned an invalid tool call index.",
          true,
        );
      let c = calls.get(t.index);
      if (!c) {
        c = {
          id: t.id || crypto.randomUUID(),
          type: "function",
          function: { name: "", arguments: "" },
        };
        calls.set(t.index, c);
      }
      if (t.id) c.id = t.id;
      if (t.function?.name) c.function.name += t.function.name;
      if (typeof t.function?.arguments === "string")
        c.function.arguments += t.function.arguments;
    }
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let n;
      while ((n = buffer.indexOf("\n")) >= 0) {
        event(buffer.slice(0, n).trim());
        buffer = buffer.slice(n + 1);
      }
      if (buffer.length > 1024 * 1024)
        throw new ModelResponseError("The model response is too large.");
    }
    buffer += decoder.decode();
    if (buffer.trim()) event(buffer.trim());
  } catch (e) {
    if (requestSignal.aborted || e instanceof ModelResponseError) throw e;
    throw new ModelResponseError(
      "The model stream was interrupted. Please retry.",
      true,
    );
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  requestSignal.throwIfAborted();
  if (!finished)
    throw new ModelResponseError(
      "The model stream ended before completion.",
      true,
    );
  if (finishReason === "length") {
    const error = new ModelResponseError(
      "The model could not finish this response within its token budget. No partial tool call was applied.",
      true,
    );
    error.code = "OUTPUT_LIMIT";
    error.toolName = [...calls.values()][0]?.function.name;
    throw error;
  }
  if (!["stop", "tool_calls"].includes(finishReason))
    throw new ModelResponseError("The model did not finish its response.");
  const result = [...calls.values()];
  if (finishReason === "tool_calls" && !result.length)
    throw new ModelResponseError(
      "The model returned an empty tool call.",
      true,
    );
  validateCalls(result, tools);
  return { role: "assistant", content, tool_calls: result };
}
export async function completion(
  endpoint,
  messages,
  tools,
  signal,
  emit,
  onRetry = () => {},
  options = {},
) {
  options = {
    ...options,
    currentUser:
      options.currentUser ||
      messages.findLast(
        (m) => m.role === "user" && typeof m.content === "string",
      ),
  };
  let forcedChunk = false;
  for (let retry = 0; retry < 2; retry++) {
    signal.throwIfAborted();
    const watch = watchProgress(signal, options.idleMs);
    try {
      return await attempt(
        endpoint,
        messages,
        tools,
        watch,
        emit,
        retry,
        options,
        forcedChunk,
      );
    } catch (e) {
      signal.throwIfAborted();
      if (watch.signal.aborted) {
        e = new ModelResponseError(
          "The local model stopped making progress. Retry or reload the model. No partial tool call was applied.",
          true,
        );
        e.code = "STALLED";
      }
      if (!e.retryable || retry === 1) throw e;
      // No tool has executed: discard the incomplete draft and regenerate this turn only.
      forcedChunk =
        e.code === "OUTPUT_LIMIT" &&
        ["propose_file", "propose_file_chunk"].includes(e.toolName) &&
        tools.some((t) => t.function.name === "propose_file_chunk");
      onRetry({ reason: e.code, chunked: forcedChunk });
      messages = [
        ...messages,
        {
          role: "user",
          content: forcedChunk
            ? e.toolName === "propose_file_chunk"
              ? "The incomplete chunk was discarded. Continue propose_file_chunk using the previously reported nextIndex and at most 500 characters. Do not restart the draft or repeat accepted chunks."
              : "The oversized file call was discarded and nothing was applied. Use propose_file_chunk now. Send only the first small portion (under 2000 characters), index 0, final false unless the entire file fits. Continue with the next index on later calls until final true. Never repeat earlier completed tools."
            : "The incomplete response was discarded. Produce a concise complete response to the current task. Use one valid compact tool call if needed. Escape quotes/newlines and do not repeat earlier completed tools.",
        },
      ];
    } finally {
      watch.stop();
    }
  }
}

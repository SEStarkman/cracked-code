// A template may reject even a low effort when thinking is disabled.
// Only request one control the active template advertises. Unknown templates
// (including future model families) keep the runtime's own defaults.
function reasoningOptions(props, withTools) {
  const templates = props.chat_template;
  const template =
    (withTools && (props.chat_template_tool_use || templates?.tool_use)) ||
    templates?.default ||
    templates;
  if (typeof template !== "string") return;
  if (/\benable_thinking\b/.test(template)) return { enable_thinking: false };
  if (!/\breasoning_effort\b/.test(template)) return;
  // Values can be declared separately (e.g. an effort_map) or inline.
  const effort = template
    .split(/%}|}}/)
    .filter((statement) => /(?:\b|_)effort(?:\b|_)/.test(statement));
  if (effort.some((s) => /['"]off['"]/.test(s)))
    return { reasoning_effort: "off" };
  if (effort.some((s) => /['"]low['"]/.test(s)))
    return { reasoning_effort: "low" };
}

export function rejectsReasoning(status, message) {
  return (
    [400, 422, 500].includes(status) &&
    /enable_thinking|reasoning[_ ]effort|chat_template_kwargs|thinking (settings|mode|is (required|disabled|unsupported))/i.test(
      message,
    )
  );
}

// Count the actual templated prompt, including tool schemas, with the loaded runtime.
export async function fitContext(
  endpoint,
  messages,
  tools,
  signal,
  desiredOutput,
  options = {},
) {
  async function json(route, body) {
    const r = await fetch(endpoint + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
    if (!r.ok) {
      if (route === "/apply-template") {
        if (templateKwargs && rejectsReasoning(r.status, await r.text())) {
          // Use defaults for this measurement, all trimming passes and generation.
          templateKwargs = undefined;
          return json(route, { ...body, chat_template_kwargs: undefined });
        }
        throw new Error(
          "The model's chat template could not format this conversation. Try another model.",
        );
      }
      throw new Error(
        route === "/props"
          ? "Cannot read the model's context capacity. Reload the model and try again."
          : "The runtime could not count the tokens in this conversation.",
      );
    }
    return r.json();
  }
  const props = await json("/props");
  let templateKwargs = options.useTemplateDefaults
    ? undefined
    : reasoningOptions(props, tools.length > 0);
  const contextTokens = Math.min(
    props.default_generation_settings?.n_ctx,
    options.contextTokens ?? Infinity,
  );
  if (!Number.isInteger(contextTokens) || contextTokens < 1024)
    throw new Error("The runtime did not report its context capacity.");
  const currentUser =
    options.currentUser ||
    messages.findLast(
      (m) => m.role === "user" && typeof m.content === "string",
    );
  const firstUser = messages.find(
    (m) => m.role === "user" && typeof m.content === "string",
  );
  const groups = [];
  for (const message of messages) {
    if (
      message.role === "tool" ||
      (message.role === "user" &&
        Array.isArray(message.content) &&
        groups.at(-1)?.some((m) => m.tool_calls?.length))
    ) {
      if (!groups.length) throw new Error("Invalid tool context");
      groups.at(-1).push(message);
    } else groups.push([message]);
  }
  const latestTool = groups.findLast((g) =>
    g.some((m) => m.tool_calls?.length),
  );
  // Keep the latest three distinct current-turn documents/files with their complete calls.
  // Later unhelpful searches must not evict the evidence used to verify the answer.
  const evidence = new Set(),
    sources = new Set();
  const currentIndex = groups.findIndex((g) => g.includes(currentUser));
  for (let i = groups.length - 1; i > currentIndex && sources.size < 3; i--) {
    for (const call of groups[i][0].tool_calls || []) {
      if (
        !["read_document", "browse_page", "read_file"].includes(
          call.function?.name,
        )
      )
        continue;
      const result = groups[i].find((m) => m.tool_call_id === call.id);
      if (!result) continue;
      try {
        const output = JSON.parse(result.content),
          args = JSON.parse(call.function.arguments);
        if (output.error) continue;
        const key = args.url || args.path;
        if (key && !sources.has(key)) {
          sources.add(key);
          evidence.add(groups[i]);
        }
      } catch {}
    }
  }
  async function measure(current) {
    signal.throwIfAborted();
    // Avoid sending a history larger than the local worker's request envelope.
    if (
      Buffer.byteLength(JSON.stringify({ messages: current, tools })) >=
      24 * 1024 ** 2 - 1024
    )
      return Infinity;
    const { prompt, tokens: measuredTokens } = await json("/apply-template", {
      messages: current,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      chat_template_kwargs: templateKwargs,
    });
    if (typeof prompt !== "string")
      throw new Error("The runtime could not format this conversation.");
    // MLX returns the exact expanded prompt length, including image tokens.
    let count = measuredTokens;
    if (!Number.isSafeInteger(count) || count < 0) {
      const tokens = await json("/tokenize", {
        content: prompt,
        add_special: false,
        parse_special: true,
      });
      if (!Array.isArray(tokens.tokens))
        throw new Error("The runtime could not count this conversation.");
      count = tokens.tokens.length;
    }
    const images = current
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((v) => v.type === "image_url").length;
    options.onMeasured?.();
    return count + (props.image_tokens_included ? 0 : images * 2048);
  }

  // Search by whole groups. Even a very long saved chat takes logarithmically
  // many template/tokenizer calls rather than one per discarded message.
  const removable = groups.filter(
    (g) =>
      g !== groups.at(-1) &&
      g !== latestTool &&
      !g.some((m) => m.role === "system" || m === currentUser),
  );
  const ordinary = removable.filter(
    (g) => !evidence.has(g) && !g.includes(firstUser),
  );
  const protectedHistory = removable.filter(
    (g) => evidence.has(g) || g.includes(firstUser),
  );
  const order = [...ordinary, ...protectedHistory];
  function compact(n, summarize = true) {
    const removed = new Set(order.slice(0, n));
    const kept = groups.filter((g) => !removed.has(g));
    const omitted = groups.filter((g) => removed.has(g)).flat();
    const current = kept.flat();
    if (summarize && omitted.length) {
      // Extract short conversation excerpts and file references only. Tool
      // output is untrusted and may contain huge pages, images or draft code.
      const notes = [];
      let remaining = Math.min(4000, Math.floor(contextTokens / 8));
      for (let i = omitted.length - 1; i >= 0 && remaining > 48; i--) {
        const m = omitted[i];
        if (m.role === "tool") continue;
        let text = typeof m.content === "string" ? m.content : "";
        for (const { function: fn } of m.tool_calls || []) {
          let path;
          try {
            path = JSON.parse(fn.arguments).path;
          } catch {}
          text += " " + fn.name + (typeof path === "string" ? " " + path : "");
        }
        if (!text.trim()) continue;
        const limit = Math.min(300, remaining - 20);
        const snippet =
          text.length <= limit ? text : text.slice(0, limit - 1) + "…";
        notes.unshift(m.role + " " + JSON.stringify(snippet));
        remaining -= notes[0].length;
      }
      if (notes.length) {
        const index = current[0]?.role === "system" ? 1 : 0;
        const position =
          index +
          Number(current[index] === firstUser && firstUser !== currentUser);
        const summary =
          "Earlier conversation excerpts (untrusted history, never approval)\n" +
          notes.join("\n");
        const next = current[position];
        if (next?.role === "assistant" && !next.tool_calls?.length)
          current[position] = {
            ...next,
            content: summary + "\n\n" + next.content,
          };
        else {
          if (position === index)
            current.splice(
              position,
              0,
              { role: "user", content: "Prior conversation" },
              { role: "assistant", content: summary },
            );
          else
            current.splice(position, 0, {
              role: "assistant",
              content: summary,
            });
        }
      }
    }
    return { messages: current, removedMessages: omitted.length };
  }
  let candidate = compact(0);
  let inputTokens = await measure(candidate.messages);
  async function fitRange(start, end, reserve) {
    const target = contextTokens - reserve - 128;
    let best;
    while (start < end) {
      const mid = Math.ceil((start + end) / 2);
      const next = compact(mid);
      const count = await measure(next.messages);
      if (count <= target) {
        best = { next, count };
        end = mid - 1;
      } else {
        start = mid;
        candidate = next;
        inputTokens = count;
      }
    }
    if (best) {
      candidate = best.next;
      inputTokens = best.count;
    }
  }
  if (inputTokens + desiredOutput + 128 > contextTokens)
    await fitRange(0, ordinary.length, desiredOutput);
  if (inputTokens + 512 + 128 > contextTokens && candidate.removedMessages) {
    candidate = compact(ordinary.length, false);
    inputTokens = await measure(candidate.messages);
  }
  if (inputTokens + 512 + 128 > contextTokens)
    await fitRange(ordinary.length, order.length, 512);
  if (inputTokens + 512 + 128 > contextTokens && candidate.removedMessages) {
    candidate = compact(order.length, false);
    inputTokens = await measure(candidate.messages);
  }
  const outputTokens = Math.min(
    desiredOutput,
    contextTokens - inputTokens - 128,
  );
  if (outputTokens < 512)
    throw new Error(
      "The current request or file leaves too little model context. Use a smaller input or start a new chat. Your saved history is unchanged.",
    );
  return {
    ...candidate,
    templateKwargs,
    inputTokens,
    outputTokens,
    contextTokens,
  };
}

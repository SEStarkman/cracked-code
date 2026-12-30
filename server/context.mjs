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
  const contextTokens = props.default_generation_settings?.n_ctx;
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
  const kept = [...groups];
  let removedMessages = 0,
    inputTokens;
  while (true) {
    const current = kept.flat();
    const { prompt, tokens: measuredTokens } = await json("/apply-template", {
      messages: current,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      chat_template_kwargs: templateKwargs,
    });
    if (typeof prompt !== "string")
      throw new Error("The runtime could not format this conversation.");
    const tokens = await json("/tokenize", {
      content: prompt,
      add_special: false,
      parse_special: true,
    });
    if (!Array.isArray(tokens.tokens))
      throw new Error("The runtime could not count this conversation.");
    const images = current
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((v) => v.type === "image_url").length;
    inputTokens =
      (Number.isSafeInteger(measuredTokens)
        ? measuredTokens
        : tokens.tokens.length) +
      (props.image_tokens_included ? 0 : images * 2048); // Conservative reserve for image preprocessing.
    if (inputTokens + desiredOutput + 128 <= contextTokens) break;
    let i = kept.findIndex(
      (g, index) =>
        index !== kept.length - 1 &&
        g !== latestTool &&
        !evidence.has(g) &&
        !g.some(
          (m) => m.role === "system" || m === firstUser || m === currentUser,
        ),
    );
    if (i < 0 && inputTokens + 512 + 128 > contextTokens) {
      // Evidence is preferred, but several large pages cannot make the current request unusable.
      i = kept.findIndex((g) => evidence.has(g) && g !== latestTool);
    }
    if (i < 0) break;
    removedMessages += kept[i].length;
    kept.splice(i, 1);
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
    messages: kept.flat(),
    templateKwargs,
    inputTokens,
    outputTokens,
    contextTokens,
    removedMessages,
  };
}

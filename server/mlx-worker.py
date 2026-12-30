"""Single-model MLX text/vision service for the IDE. Never downloads model code or files."""

import base64, copy, io, json, re, select, socket, sys, threading, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image
import mlx.core as mx
from mlx_vlm import load, stream_generate
from mlx_vlm.utils import prepare_inputs
from mlx_vlm.models import cache
from mlx_lm.utils import load_tokenizer
from mlx_lm import load as load_text, stream_generate as stream_text
from mlx_lm.sample_utils import make_sampler

MODEL = Path(sys.argv[1])
config = json.loads((MODEL / "config.json").read_text())
text_config = config.get("text_config") or config
native_context = next(
    (int(v) for c in (text_config, config)
     for v in (c.get("max_position_embeddings"), c.get("context_length"))
     if str(v).isdigit() and int(v) > 0),
    8192,
)
CONTEXT = min(int(sys.argv[4]) if len(sys.argv) > 4 else native_context, native_context)
VISION = sys.argv[3] == "vision"
if VISION:
    model, processor = load(str(MODEL), trust_remote_code=False)
    tokenizer = load_tokenizer(MODEL, {"trust_remote_code": False})
else:
    model, tokenizer = load_text(
        str(MODEL),
        tokenizer_config={"trust_remote_code": False},
        trust_remote_code=False,
    )
    # Some published Qwen Coder Next conversions incorrectly declare json_tools
    # while their actual chat template requests <function=...> XML calls.
    # Override only that observed architecture/template mismatch, never its files.
    if config.get("model_type") == "qwen3_next" and "<function=" in (
        tokenizer.chat_template or ""
    ):
        tokenizer = load_tokenizer(
            MODEL, {"trust_remote_code": False, "tool_parser_type": "qwen3_coder"}
        )
    processor = tokenizer
lock = threading.Lock()
Image.MAX_IMAGE_PIXELS = 16_000_000


def prepare(body):
    messages = copy.deepcopy(body["messages"])
    images = []
    for m in messages:
        if m.get("content") is None:
            m["content"] = ""
        for call in m.get("tool_calls", []):
            f = call["function"]
            if isinstance(f["arguments"], str):
                f["arguments"] = json.loads(f["arguments"])
        if isinstance(m.get("content"), list):
            for part in m["content"]:
                if part.get("type") == "image_url":
                    if not VISION:
                        raise ValueError("This model does not support images")
                    url = part["image_url"]["url"]
                    if not url.startswith(
                        (
                            "data:image/png;base64,",
                            "data:image/jpeg;base64,",
                            "data:image/webp;base64,",
                        )
                    ):
                        raise ValueError("Images must be inline PNG, JPEG or WebP")
                    image = Image.open(
                        io.BytesIO(
                            base64.b64decode(url.split(",", 1)[1], validate=True)
                        )
                    )
                    if image.width * image.height > 16_000_000:
                        raise ValueError("Image exceeds pixel limit")
                    images.append(image.convert("RGB"))
    args = dict(body.get("chat_template_kwargs") or {})
    prompt = tokenizer.apply_chat_template(
        messages,
        tools=body.get("tools") or None,
        tokenize=False,
        add_generation_prompt=True,
        **args,
    )
    if not VISION:
        return prompt, {}, len(tokenizer.encode(prompt, add_special_tokens=False))
    inputs = prepare_inputs(
        processor,
        images=images or None,
        prompts=prompt,
        image_token_index=config.get("image_token_index"),
        add_special_tokens=False,
    )
    count = int(inputs["input_ids"].size)
    if "attention_mask" in inputs:
        inputs["mask"] = inputs.pop("attention_mask")
    return prompt, inputs, count


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("Origin"):
            return self.reply({"error": "Browser requests disabled"}, 403)
        if self.path == "/health":
            return self.reply({"status": "ok"})
        if self.path == "/props":
            return self.reply(
                {
                    "default_generation_settings": {"n_ctx": CONTEXT},
                    "image_tokens_included": True,
                    "chat_template": getattr(tokenizer, "chat_template", None),
                    "vision": VISION,
                    "tools": tokenizer.has_tool_calling,
                }
            )
        self.reply({"error": "Not found"}, 404)

    def do_POST(self):
        streamed = False
        try:
            if self.headers.get("Origin"):
                return self.reply({"error": "Browser requests disabled"}, 403)
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 24 * 1024 * 1024:
                return self.reply({"error": "Invalid request size"}, 413)
            body = json.loads(self.rfile.read(n))
            if not isinstance(body, dict):
                raise ValueError("Expected object")
            if (
                body.get("model", "default_model") not in ("default_model", str(MODEL))
                or body.get("adapters")
                or body.get("draft_model")
            ):
                raise ValueError("Only the selected model is available")
            with lock:
                if self.path == "/tokenize":
                    # Expanded multimodal prompt tokens from /apply-template are already counted.
                    return self.reply(
                        {
                            "tokens": tokenizer.encode(
                                body["content"], add_special_tokens=False
                            )
                        }
                    )
                if self.path not in ("/apply-template", "/v1/chat/completions"):
                    return self.reply({"error": "Not found"}, 404)
                prompt, inputs, count = prepare(body)
                if self.path == "/apply-template":
                    return self.reply({"prompt": prompt, "tokens": count})
                maximum = int(body.get("max_tokens", 4096))
                if maximum < 1 or maximum > 6144 or count + maximum > CONTEXT:
                    raise ValueError("Context capacity exceeded")
                tools = body.get("tools") or []
                if tools and not tokenizer.has_tool_calling:
                    raise ValueError("This model template does not support tools")
                streamed = bool(body.get("stream", False))
                ident = "chatcmpl-" + str(uuid.uuid4())

                def event(delta=None, finish=None, error=None, **progress):
                    obj = (
                        {"error": error}
                        if error
                        else {
                            "id": ident,
                            **progress,
                            "object": "chat.completion.chunk",
                            "choices": [
                                {
                                    "index": 0,
                                    "delta": delta or {},
                                    "finish_reason": finish,
                                }
                            ],
                        }
                    )
                    self.wfile.write(("data: " + json.dumps(obj) + "\n\n").encode())
                    self.wfile.flush()

                if streamed:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                text = ""
                sent = 0
                reason = "stop"
                last = None
                def prefill(processed, total):
                    if streamed and processed > 0:
                        event(prompt_tokens_processed=processed)

                # MLX-VLM has no prompt callback. Observe the growing KV cache
                # only until the first token. A stalled offset sends no event.
                monitor = None
                prefilled = threading.Event()
                if streamed and VISION and count > 512:
                    layers = cache.make_prompt_cache(model.language_model)
                    inputs["prompt_cache"] = layers

                    def report_offsets():
                        previous = 0
                        while not prefilled.wait(1):
                            offsets = (getattr(layer, "offset", None) for layer in layers)
                            current = max((n for n in offsets if isinstance(n, int)), default=0)
                            if previous < current <= count:
                                try:
                                    prefill(current, count)
                                except OSError:
                                    return
                                previous = current

                    monitor = threading.Thread(target=report_offsets, daemon=True)
                    monitor.start()

                generator = (
                    stream_generate(
                        model,
                        processor,
                        prompt,
                        max_tokens=maximum,
                        temperature=float(body.get("temperature", 0.2)),
                        prefill_step_size=512,
                        **inputs,
                    )
                    if VISION
                    else stream_text(
                        model,
                        tokenizer,
                        prompt,
                        max_tokens=maximum,
                        prompt_progress_callback=prefill,
                        sampler=make_sampler(float(body.get("temperature", 0.2))),
                        prefill_step_size=512,
                    )
                )
                try:
                    for last in generator:
                        if monitor:
                            prefilled.set()
                            monitor.join()
                            monitor = None
                        if select.select([self.connection], [], [], 0)[
                            0
                        ] and not self.connection.recv(1, socket.MSG_PEEK):
                            return
                        text += last.text
                        if last.finish_reason:
                            reason = last.finish_reason
                        # Hold delimiter prefixes so tool markup never appears as answer text.
                        boundary = (
                            text.find(tokenizer.tool_call_start)
                            if tokenizer.has_tool_calling
                            else -1
                        )
                        end = boundary if boundary >= 0 else max(0, len(text) - 64)
                        if streamed and end > sent:
                            event({"content": text[sent:end]}, generated_tokens=last.generation_tokens)
                            sent = end
                        elif streamed:
                            # Tool JSON stays private until the parser validates it.
                            event(generated_tokens=last.generation_tokens)
                finally:
                    prefilled.set()
                    if monitor:
                        monitor.join()
                    generator.close()
                calls = []
                answer = text
                if tokenizer.has_tool_calling and tokenizer.tool_call_start in text:
                    start, end = tokenizer.tool_call_start, tokenizer.tool_call_end
                    answer = text.split(start, 1)[0]
                    matches = re.findall(
                        re.escape(start) + "(.*?)" + re.escape(end), text, re.S
                    )
                    if not matches:
                        raise ValueError(
                            "Failed to parse incomplete tool call arguments"
                        )
                    formatter = __import__(
                        "mlx_lm.server", fromlist=["ToolCallFormatter"]
                    ).ToolCallFormatter(
                        tokenizer.tool_parser, tools, streaming=streamed
                    )
                    calls = formatter([m.strip() for m in matches])
                    if not calls:
                        raise ValueError("Failed to parse tool call arguments")
                    if reason != "length":
                        reason = "tool_calls"
                if streamed:
                    if len(answer) > sent:
                        event({"content": answer[sent:]})
                    if calls:
                        event({"tool_calls": calls})
                    event(finish=reason)
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                else:
                    self.reply(
                        {
                            "choices": [
                                {
                                    "index": 0,
                                    "message": {
                                        "role": "assistant",
                                        "content": answer,
                                        "tool_calls": calls,
                                    },
                                    "finish_reason": reason,
                                }
                            ],
                            "usage": {
                                "prompt_tokens": count,
                                "completion_tokens": (
                                    last.generation_tokens if last else 0
                                ),
                            },
                        }
                    )
                mx.clear_cache()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            if streamed:
                try:
                    event(error={"message": str(e)})
                except (BrokenPipeError, ConnectionResetError):
                    pass
            else:
                self.reply({"error": {"message": str(e)}}, 400)


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[2])), Handler).serve_forever()

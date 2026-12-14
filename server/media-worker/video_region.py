"""Regenerate a marked region of an existing clip with the pinned LTX distilled retake.

Only a bounded window around the marked time range is encoded and denoised. Inside the
window, latent tokens outside the marked frames and cells stay clean conditioning
(per-token denoise mask, as upstream retake does for time ranges). Every frame and pixel
outside the marked region is copied from the source decode, not from the VAE round trip.
"""

LATENT_SCALE = 32
CONTEXT_FRAMES = 24
MAX_EDIT_FRAMES = 121
MAX_WORKING_SIDE = 1024


def latent_index(frame):
    """Causal VAE: latent 0 covers pixel frame 0, latent k covers pixel frames 8k-7..8k."""
    return 0 if frame <= 0 else (frame - 1) // 8 + 1


def latent_frames(index):
    """Pixel frames (window-relative, inclusive start, exclusive end) of one latent frame."""
    return (0, 1) if index == 0 else (8 * index - 7, 8 * index + 1)


def plan_window(total, start, end, context=CONTEXT_FRAMES):
    """Return (window_start, window_frames, tail) for an 8k+1-frame window over start..end.

    The window keeps up to ``context`` clean frames before the range. When the clip allows it,
    it also adds one tail latent frame after the range, whose last pixel frame is pinned as an
    independently encoded keyframe. Clean tokens after the range would otherwise carry the
    marked pixels back in, because the video VAE is causal.
    """
    if not (0 <= start < end <= total) or end - start > MAX_EDIT_FRAMES:
        raise ValueError("Choose a time range of up to five seconds inside the clip")
    if total < 9:
        raise ValueError("The clip is too short to edit")
    fallback = None
    preferred = max(0, start - context)
    # Closest start to the preferred context first; a later start can be needed near the clip end.
    for first in sorted(range(0, start + 1), key=lambda v: (abs(v - preferred), -v)):
        last_latent = latent_index(end - first - 1)
        frames = 1 + 8 * (last_latent + 1)
        if frames >= 9 and first + frames <= total:
            return first, frames, True
        frames = 1 + 8 * last_latent
        if fallback is None and frames >= 9 and first + frames <= total:
            fallback = (first, frames, False)
    if fallback:
        return fallback
    raise ValueError("The marked range does not fit one editing window")


def plan_clip(total, start, end):
    """plan_window, plus how many copies of the last frame to append.

    Generated clips hold 8k frames, so a range from the first frames to the clip end has no
    8k+1 window inside the clip. The window then runs up to seven frames past the end.
    """
    try:
        return (*plan_window(total, start, end), 0)
    except ValueError:
        pad = -(total - 1) % 8
        if not pad or end > total:
            raise
    first, frames, tail = plan_window(total + pad, start, end)
    return first, frames, tail, max(0, first + frames - total)


def working_size(width, height):
    scale = min(1.0, MAX_WORKING_SIDE / max(width, height))
    w = max(LATENT_SCALE, round(width * scale / LATENT_SCALE) * LATENT_SCALE)
    h = max(LATENT_SCALE, round(height * scale / LATENT_SCALE) * LATENT_SCALE)
    return w, h


def cell_mask(mask, cells_w, cells_h, grow=2):
    """Latent cells touched by the marked pixels, grown by ``grow`` cells. ``mask`` is HxW bool."""
    import numpy as np
    h, w = mask.shape
    cells = np.zeros((cells_h, cells_w), bool)
    ys, xs = np.nonzero(mask)
    if len(ys):
        cy = np.minimum(ys * cells_h // h, cells_h - 1)
        cx = np.minimum(xs * cells_w // w, cells_w - 1)
        cells[cy, cx] = True
    for _ in range(grow):
        grown = cells.copy()
        grown[1:, :] |= cells[:-1, :]
        grown[:-1, :] |= cells[1:, :]
        grown[:, 1:] |= cells[:, :-1]
        grown[:, :-1] |= cells[:, 1:]
        cells = grown
    return cells


def feather(mask, radius):
    """Soft alpha that is 1 on the marked pixels and fades out over ``radius`` pixels."""
    import numpy as np
    alpha = mask.astype(np.float32)
    if radius <= 0:
        return alpha
    def box(values, axis):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (radius, radius)
        padded = np.pad(values, pad, mode="edge")
        summed = np.cumsum(padded, axis=axis, dtype=np.float64)
        summed = np.insert(summed, 0, 0, axis=axis)
        size = 2 * radius + 1
        hi = np.take(summed, range(size, summed.shape[axis]), axis=axis)
        lo = np.take(summed, range(0, summed.shape[axis] - size), axis=axis)
        return ((hi - lo) / size).astype(np.float32)
    grown = box(box(alpha, 0), 1) > 0
    soft = box(box(grown.astype(np.float32), 0), 1)
    return np.maximum(alpha, soft)


def region_edit(request, event, check):
    import numpy as np
    import av
    import mlx.core as mx
    from fractions import Fraction
    from PIL import Image
    from ltx_pipelines_mlx.retake import RetakePipeline, encode_video_tensor
    from ltx_core_mlx.components.patchifiers import compute_video_latent_shape
    from ltx_core_mlx.conditioning.mask_utils import first_frame_keyframes_mask
    from ltx_core_mlx.conditioning.types.keyframe_cond import VideoConditionByKeyframeIndex
    from ltx_core_mlx.conditioning.types.latent_cond import LatentState, noise_latent_state
    from ltx_core_mlx.model.video_vae.video_vae import _compute_decode_tiling
    from ltx_core_mlx.utils.memory import aggressive_cleanup
    from ltx_core_mlx.utils.positions import compute_audio_positions, compute_audio_token_count, compute_video_positions

    source = request["source"]
    with av.open(source) as movie:
        stream = movie.streams.video[0]
        rate = stream.average_rate or stream.guessed_rate
        width, height = stream.codec_context.width, stream.codec_context.height
        total = sum(1 for _ in movie.decode(video=0))
    if not rate or not 1 <= float(rate) <= 60:
        raise ValueError("Choose a clip from 1 to 60 frames per second")
    fps = float(rate)
    if total > 60 * 60 or width < 64 or height < 64 or width > 2048 or height > 2048:
        raise ValueError("Choose a clip up to 60 seconds and 2048 pixels")
    start = round(request["startSeconds"] * fps)
    end = min(total, round(request["endSeconds"] * fps))
    first, frames, tail, pad = plan_clip(total, start, end)
    work_w, work_h = working_size(width, height)

    marked = None
    if request.get("mask"):
        with Image.open(request["mask"]) as image:
            if image.size != (width, height):
                raise ValueError("The marked region does not match the clip size")
            marked = np.asarray(image.convert("L")) > 127
        if not marked.any():
            raise ValueError("Mark the part to fix")

    window = []
    with av.open(source) as movie:
        for index, frame in enumerate(movie.decode(video=0)):
            if index >= first + frames:
                break
            if index >= first:
                window.append(frame.to_ndarray(format="rgb24"))
    window += window[-1:] * pad
    if len(window) != frames:
        raise ValueError("The clip could not be read")
    check()

    event(stage="Loading video model")
    class Pipeline(RetakePipeline):
        def _stepwise_hook(self, latent_frames, latent_height, latent_width, *, stage=None):
            def progress(step_idx, num_steps, video_x0, sigma):
                check()
                event(stage="Regenerating region", step=step_idx + 1, total=num_steps)
            return progress

    pipe = Pipeline(model_dir=request["model"], gemma_model_id=request["gemma"], low_memory=True, distilled=True)
    pipe.generate_audio = False
    F, H, W = compute_video_latent_shape(frames, work_h, work_w)
    rel_start, rel_end = start - first, end - first
    lat_start, lat_end = latent_index(rel_start), latent_index(rel_end - 1) + 1
    cells = cell_mask(marked, W, H, 2) if marked is not None else np.ones((H, W), bool)
    erase_first, erase_last = latent_frames(lat_start)[0], frames - 1 if tail else frames
    # The VAE's receptive field reaches past one latent cell and forward in time, so clean
    # tokens would otherwise carry the marked pixels back in. Replace only the marked pixels
    # with the nearest unmarked frame's pixels before encoding; the model output replaces them.
    erase = None
    if marked is not None:
        erase = Image.fromarray((feather(marked, 8) > 0).astype(np.uint8) * 255)
        if (work_w, work_h) != (width, height):
            erase = erase.resize((work_w, work_h), Image.NEAREST)
        donor_index = frames - 1 if tail else max(0, erase_first - 1)
        donor = Image.fromarray(window[donor_index]).resize((work_w, work_h), Image.BICUBIC)
    def prepared(index, f):
        image = Image.fromarray(f)
        if (work_w, work_h) != (width, height):
            image = image.resize((work_w, work_h), Image.BICUBIC)
        if erase is not None and erase_first <= index < erase_last:
            image.paste(donor, mask=erase)
        return np.asarray(image)
    pixels = np.stack([prepared(i, f) for i, f in enumerate(window)])
    tensor = mx.array(pixels).astype(mx.float32).transpose(3, 0, 1, 2)[None] / 127.5 - 1.0
    tensor = tensor.astype(mx.bfloat16)
    end_pixels = pixels[-1:].copy()
    del pixels
    event(stage="Reading video")
    source_latent = pipe.image_conditioner(lambda encoder: encode_video_tensor(encoder, tensor), free_after=True)
    del tensor
    aggressive_cleanup()
    check()

    grid = np.zeros((F, H, W), np.float32)
    grid[lat_start:] = cells
    denoise_mask = mx.array(grid.reshape(1, F * H * W, 1)).astype(mx.bfloat16)

    event(stage="Encoding description")
    ((video_embeds, audio_embeds),) = pipe._encode_prompts(request["prompt"])
    if pipe.dit is None:
        pipe.dit = pipe._load_distilled_transformer()
    tokens, _ = pipe.video_patchifier.patchify(source_latent)
    audio_T = compute_audio_token_count(frames, frame_rate=fps)
    audio_tokens, audio_T = pipe.audio_patchifier.patchify(mx.zeros((1, 8, audio_T, 16), dtype=mx.bfloat16))
    video_state = LatentState(
        latent=tokens, clean_latent=tokens, denoise_mask=denoise_mask,
        positions=compute_video_positions(F, H, W, frame_rate=fps),
        keyframes_mask=first_frame_keyframes_mask(denoise_mask, H * W),
    )
    if tail:
        # The original frame just after the edit, encoded on its own, is where the region lands.
        end_frame = mx.array(end_pixels).astype(mx.float32).transpose(3, 0, 1, 2)[None] / 127.5 - 1.0
        end_latent = pipe.image_conditioner(lambda encoder: encode_video_tensor(encoder, end_frame.astype(mx.bfloat16)), free_after=True)
        end_tokens, _ = pipe.video_patchifier.patchify(end_latent)
        video_state = VideoConditionByKeyframeIndex(frames - 1, end_tokens, (F, H, W), fps, 1.0).apply(video_state, (F, H, W))
    video_state = noise_latent_state(video_state, sigma=1.0, seed=request["seed"])
    audio_state = LatentState(
        latent=audio_tokens, clean_latent=audio_tokens,
        denoise_mask=mx.zeros((1, audio_T, 1), dtype=mx.bfloat16),
        positions=compute_audio_positions(audio_T), frozen=True,
    )
    check()
    output = pipe._distilled_denoise(video_state, audio_state, video_embeds, audio_embeds, (F, H, W), 8)
    latent = pipe.video_patchifier.unpatchify(output.video_latent[:, :F * H * W], (F, H, W))
    mx.eval(latent)
    del output, video_state, audio_state, source_latent
    pipe.dit = None
    aggressive_cleanup()
    check()

    event(stage="Decoding video")
    decoder = pipe.video_decoder_block.load()
    decoded = []
    for chunk in decoder.tiled_decode(latent, _compute_decode_tiling(latent.shape, frame_rate=fps)):
        check()
        values = ((mx.clip(chunk[0], -1.0, 1.0) + 1.0) * 127.5).astype(mx.uint8).transpose(1, 2, 3, 0)
        mx.eval(values)
        decoded.extend(np.array(values))
        del chunk, values
    if len(decoded) < frames:
        raise ValueError("The video decoder returned an incomplete window")
    del latent, decoder
    pipe.video_decoder_block._decoder = None
    aggressive_cleanup()

    # Frames the model regenerated: whole latent frames from the marked range up to the pinned frame.
    edit_first, edit_last = first + erase_first, min(total, first + erase_last)
    if marked is None:
        alpha = np.ones((height, width, 1), np.float32)
    else:
        region = np.asarray(Image.fromarray(cells.astype(np.uint8) * 255).resize((width, height), Image.NEAREST)) > 0
        radius = max(2, round(min(width / W, height / H) / 4))
        alpha = (np.minimum(feather(marked, radius), region.astype(np.float32)))[..., None]

    event(stage="Saving video")
    output_path = request["output"]
    rate = Fraction(rate).limit_denominator(1001)
    with av.open(source) as movie, av.open(output_path, mode="w", options={"movflags": "+faststart"}) as out:
        target = out.add_stream("libx264", rate=rate)
        target.width, target.height, target.pix_fmt = width, height, "yuv420p"
        target.options = {"crf": "16", "preset": "medium"}
        sound = movie.streams.audio[0] if movie.streams.audio else None
        # The soundtrack is copied unchanged; only pictures are edited.
        copied = out.add_stream_from_template(sound) if sound and sound.codec_context.name == "aac" else None
        written = 0
        def encode(frame):
            nonlocal written
            check()
            if edit_first <= written < edit_last:
                original = frame.to_ndarray(format="rgb24").astype(np.float32)
                fresh = decoded[written - first]
                if (work_w, work_h) != (width, height):
                    fresh = np.asarray(Image.fromarray(fresh).resize((width, height), Image.BICUBIC))
                mixed = original * (1 - alpha) + fresh.astype(np.float32) * alpha
                frame = av.VideoFrame.from_ndarray(np.clip(mixed + 0.5, 0, 255).astype(np.uint8), format="rgb24")
            else:
                frame = av.VideoFrame.from_ndarray(frame.to_ndarray(format="rgb24"), format="rgb24")
            frame.pts = written
            frame.time_base = 1 / rate
            for packet in target.encode(frame):
                out.mux(packet)
            written += 1
        streams = [movie.streams.video[0]] + ([sound] if copied else [])
        for packet in movie.demux(*streams):
            if packet.stream.type == "video":
                for frame in packet.decode():
                    encode(frame)
            elif packet.dts is not None:
                packet.stream = copied
                out.mux(packet)
        for packet in target.encode():
            out.mux(packet)
    if written != total:
        raise ValueError("The edited clip is incomplete")
    event(editedVideo=True, frames=written, editStartFrame=edit_first, editEndFrame=edit_last, fps=fps)

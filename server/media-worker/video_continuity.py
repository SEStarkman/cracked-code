"""Local LTX continuation adapter for the pinned vendor API.

Carries the previous 25 frames of motion in latent space through both stages.
No repeated image shots, pixel crossfades, frame loops or compressed-video re-encoding.
The full latent timeline is decoded once; each new window keeps the original look guide.
"""

# A continuation window is tried this many times; below this share of the carried frames'
# spatial detail its last frame counts as fading. Measured: 0.90-1.07 normal, 0.76 fading.
FADE_ATTEMPTS = 3
FADE_DETAIL = 0.85


def continuous_video(pipe, request, event, check):
    import mlx.core as mx
    from ltx_pipelines_mlx.extend_distilled import _Carry, _pin_prefix, carry_audio_tokens
    from ltx_pipelines_mlx.utils.args import ImageConditioningInput
    from ltx_core_mlx.utils.memory import aggressive_cleanup

    frames, fps = request['frames'], request['fps']
    if not isinstance(frames, int) or not 9 <= frames <= 1441 or (frames - 1) % 8 or fps != 24:
        raise ValueError('Invalid continuous video frame plan')
    windows = (frames - 2) // 96 + 1
    first_frames = min(97, frames)
    event(window=1,totalWindows=windows,stage='Generating continuous video')
    video, audio, first = pipe.generate_two_stage(
        prompt=request['prompt'],height=request['height'],width=request['width'],
        num_frames=first_frames,frame_rate=fps,seed=request['seed'],image=request.get('image'),return_stage1=True,
    )
    half = pipe.video_patchifier.unpatchify(first.video_tokens,first.latent_dims)
    mx.eval(video,audio,half)
    del first
    event(secondsGenerated=(first_frames-1)/fps)
    remaining = frames - first_frames
    index = 1
    while remaining:
        check()
        count = min(96, remaining)
        carry = 4
        ca = carry_audio_tokens(fps)
        audio_tokens = pipe.audio_patchifier.patchify(audio)[0]
        pipe._carry = _Carry(
            video_half=pipe.video_patchifier.patchify(half[:,:,-carry:])[0],
            video_full=pipe.video_patchifier.patchify(video[:,:,-carry:])[0],
            audio=audio_tokens[:,-ca:,:],latent_frames=carry,
        )
        del audio_tokens
        window_frames = 1 + 8 * (carry + count // 8 - 1)
        event(window=index+1,totalWindows=windows,stage='Continuing motion')
        # A look guide before this window reinforces identity without pinning a new shot/pose.
        images = [ImageConditioningInput.guide(request['image'],-1,0.45)] if request.get('image') else None
        # The model sometimes ends a window by fading to black, which the next window then
        # fades back out of. A fading latent frame loses spatial detail, so a window whose
        # last frame holds much less detail than the carried frames is generated again.
        detail = lambda latent: mx.mean(mx.std(latent.astype(mx.float32),axis=(3,4))).item()
        reference = detail(video[:,:,-carry:])
        best = None
        try:
            for attempt in range(FADE_ATTEMPTS):
                check()
                seed = request['seed'] + index + attempt * 1000
                stage1,_,_,_ = pipe._stage1(
                    'Continue the existing motion naturally in the same uninterrupted shot. Keep the same face, body proportions, clothes and scene; no new shot or action reset. '+request['prompt'],request['height'],request['width'],window_frames,
                    frame_rate=fps,seed=seed,stage1_steps=None,image=None,images=images,
                    prompt_relay=None,generated_keyframes=0,enable_teacache=False,
                )
                half = pipe.video_patchifier.unpatchify(stage1.video_tokens,stage1.latent_dims)
                upscaled = pipe._upsample_latent(half)
                new_video,new_audio = pipe._stage2(
                    stage1,upscaled,num_frames=window_frames,frame_rate=fps,seed=seed,stage2_steps=None,
                    extra_conditionings=[_pin_prefix(pipe._carry.video_full,upscaled.shape[3]*upscaled.shape[4])],
                )
                kept = detail(new_video[:,:,-1:]) / reference
                mx.eval(new_video,new_audio,half)
                if best is None or kept > best[0]:
                    best = (kept,new_video,new_audio,half)
                del stage1,upscaled,new_video,new_audio,half
                if kept >= FADE_DETAIL:
                    break
        finally:
            pipe._carry = None
        _,new_video,new_audio,half = best
        video = mx.concatenate([video,new_video[:,:,carry:].astype(video.dtype)],axis=2)
        audio = mx.concatenate([audio,new_audio[:,:,ca:].astype(audio.dtype)],axis=2)
        mx.eval(video,audio,half)
        del best,new_video,new_audio
        aggressive_cleanup()
        remaining -= count
        event(secondsGenerated=(frames-1-remaining)/fps)
        index += 1
    check()
    expected = (frames-1)//8+1
    if video.shape[2] != expected:
        raise ValueError('The continued video timeline is incomplete')
    event(stage='Decoding continuous video')
    pipe._decode_and_save_video(video,audio,request['output'],frame_rate=fps,seed=request['seed'])


def configure_output(frames, check):
    """Encode the requested 24-fps duration once, dropping only the model's extra grid frame."""
    from ltx_core_mlx.model.video_vae import video_vae
    original_stream = video_vae.stream_chunks_to_ffmpeg
    original_command = video_vae.build_ffmpeg_command
    def command(*args, **kwargs):
        cmd = original_command(*args, **kwargs)
        cmd[cmd.index('-crf')+1] = '16'
        return cmd[:-1] + ['-movflags','+faststart'] + cmd[-1:]
    def stream(chunks, proc):
        def limited():
            written = 0
            for chunk in chunks:
                check()
                count = min(chunk.shape[2], frames - written)
                if count > 0:
                    yield chunk[:,:,:count]
                    written += count
                if written == frames:
                    break
            if written != frames:
                raise ValueError('The video decoder returned an incomplete timeline')
        original_stream(limited(), proc)
    video_vae.build_ffmpeg_command = command
    video_vae.stream_chunks_to_ffmpeg = stream

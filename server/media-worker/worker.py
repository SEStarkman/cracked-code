"""Fixed local media operations: video, region fixes and long-video assembly. Invoked only with app-owned job files; never remote code."""
import os, sys, json, signal, time, threading
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1")
request = json.loads(Path(sys.argv[2]).read_text())
stop = threading.Event()
signal.signal(signal.SIGTERM, lambda *_: stop.set())
parent = os.getppid()
def watch():
    while not stop.wait(2):
        if os.getppid() != parent:
            stop.set()
            if sys.argv[1] == "video": os._exit(143)
threading.Thread(target=watch, daemon=True).start()
def event(**data):
    print("CRACKEDCODE_EVENT " + json.dumps(data), flush=True)
def check():
    if stop.is_set():
        raise InterruptedError("Paused")
def ltx_environment():
    # Generation owns no resumable optimizer state. Terminate only this worker on cancel.
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    vendor=Path(__file__).resolve().parents[1]/"vendor/ltx"
    sys.path.insert(0,str(vendor))
    import imageio_ffmpeg
    os.environ.pop("IMAGEIO_FFMPEG_EXE",None)
    binary=Path(imageio_ffmpeg.get_ffmpeg_exe()).resolve()
    if not binary.is_relative_to(Path(imageio_ffmpeg.__file__).resolve().parent/"binaries"):
        raise RuntimeError("The managed video encoder is missing; reinstall media tools")
    tools=Path(request["output"]).parent/"tools"
    tools.mkdir(exist_ok=True)
    link=tools/"ffmpeg"
    if not link.exists():link.symlink_to(binary)
    if link.resolve()!=binary:raise ValueError("The managed video encoder path is invalid")
    os.environ["PATH"]=str(tools)+":/usr/bin:/bin"
    os.environ["LTX2_COMPUTE_DTYPE"]="float16"
    if request.get("decodeBudgetGB"):os.environ["LTX2_VAE_DECODE_BUDGET_GB"]=str(request["decodeBudgetGB"])
def region():
    ltx_environment()
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    from video_region import region_edit
    region_edit(request,event,check)
def video():
    import contextlib
    import gc
    ltx_environment()
    from ltx_pipelines_mlx.extend_distilled import ExtendDistilledPipeline
    from ltx_pipelines_mlx import _base, distilled, ti2vid_two_stages
    def mapped(label):
        value=label.lower()
        if "decod" in value or "mux" in value:return "Decoding video"
        if "gemma" in value or "prompt" in value:return "Encoding description"
        if "upscal" in value:return "Refining video"
        if "load" in value:return "Loading video model"
        return "Generating video"
    for module in (_base,distilled,ti2vid_two_stages):
        if not hasattr(module,"phase"):continue
        original=module.phase
        def wrapper(original):
            @contextlib.contextmanager
            def phase(label,*,verbose=True):
                check();event(stage=mapped(label))
                with original(label,verbose=verbose):yield
            return phase
        module.phase=wrapper(original)
    class Pipeline(ExtendDistilledPipeline):
        def _stepwise_hook(self,latent_frames,latent_height,latent_width,*,stage=None):
            def progress(step_idx,num_steps,video_x0,sigma):
                check();event(stage="Refining video" if stage==2 else "Generating video",step=step_idx+1,total=num_steps)
            return progress
    event(stage="Loading video model")
    pipe=Pipeline(model_dir=request["model"],gemma_model_id=request["gemma"],low_memory=True)
    pipe.generate_audio=False
    if request.get("continuity",{}).get("mode") == "latent-carry":
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from video_continuity import continuous_video, configure_output
        configure_output(request["frames"]-1,check)
        continuous_video(pipe,request,event,check)
    else:
        pipe.generate_and_save(prompt=request["prompt"],output_path=request["output"],height=request["height"],width=request["width"],num_frames=request["frames"],frame_rate=float(request["fps"]),seed=request["seed"],image=request.get("image"))

    check()
    del pipe;gc.collect()
    import av
    with av.open(request["output"]) as movie:
        count=sum(1 for _ in movie.decode(video=0))
    expected=request["frames"]-(1 if request.get("continuity",{}).get("mode")=="latent-carry" else 0)
    if count!=expected:raise ValueError("The video renderer returned an incomplete clip")
    event(generatedVideo=True,frames=count)
def assemble():
    import av
    output=av.open(request["output"],mode="w")
    stream=output.add_stream("libx264",rate=request["fps"])
    stream.width=request["width"];stream.height=request["height"];stream.pix_fmt="yuv420p"
    stream.options={"crf":"18","preset":"fast"}
    count=0
    try:
        for source in request["sources"]:
            with av.open(source["file"]) as clip:
                for index,frame in enumerate(clip.decode(video=0)):
                    check()
                    if index >= source["frames"]: break
                    frame=frame.reformat(width=stream.width,height=stream.height,format="yuv420p")
                    frame.pts=count;frame.time_base=__import__('fractions').Fraction(1,request["fps"])
                    for packet in stream.encode(frame):output.mux(packet)
                    count+=1
        for packet in stream.encode():output.mux(packet)
    finally: output.close()
    if count != sum(s["frames"] for s in request["sources"]):
        raise ValueError("A video shot was incomplete")
    event(assembled=True,frames=count)
try:
    {"assemble":assemble,"video":video,"region":region}[sys.argv[1]]()
except InterruptedError:
    event(paused=True,stage="Paused")
except Exception as error:
    event(error=str(error))
    raise

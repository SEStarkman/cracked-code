"""Fixed local character operations. Invoked only with app-owned job files; never remote code."""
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
def prepare():
    import hashlib, gc
    import numpy as np
    import cv2
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 40_000_000
    root = Path(request["models"])
    vision = root / "vision/models"
    detector = cv2.FaceDetectorYN.create(str(vision / "face_detection_yunet/face_detection_yunet_2023mar.onnx"), "", (640,640), 0.8, 0.3, 5000)
    recognizer = cv2.FaceRecognizerSF.create(str(vision / "face_recognition_sface/face_recognition_sface_2021dec.onnx"), "")
    dataset = Path(request["dataset"])
    dataset.mkdir(parents=True, exist_ok=True)
    seen, records, face_features = set(), [], []
    for i, photo in enumerate(request["photos"]):
        check()
        with Image.open(photo["path"]) as original:
            original.load()
            image = ImageOps.exif_transpose(original).convert("RGB")
        if min(image.size) < 256:
            raise ValueError("Use photos at least 256 pixels on each side")
        image.thumbnail((1536,1536))
        fingerprint = hashlib.sha256(image.tobytes()).hexdigest()
        if fingerprint in seen:
            raise ValueError("Remove duplicate photos and add different angles")
        seen.add(fingerprint)
        frame = cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
        scale = min(1, 800/max(image.size))
        frame = cv2.resize(frame, (round(frame.shape[1]*scale), round(frame.shape[0]*scale)))
        detector.setInputSize((frame.shape[1],frame.shape[0]))
        _, faces = detector.detect(frame)
        faces = [] if faces is None else faces
        if len(faces) > 1:
            raise ValueError("Use photos containing only the character; a photo has multiple faces")
        if photo["role"] == "face":
            if not len(faces):
                raise ValueError("A face photo has no clear face. Choose a closer, well-lit photo")
            feature = recognizer.feature(recognizer.alignCrop(frame, faces[0])).flatten()
            feature = feature / np.linalg.norm(feature)
            face_features.append(feature)
        output = dataset / f"{i:03d}.jpg"
        image.save(output, quality=95, exif=b"")
        records.append({"file":str(output),"role":photo["role"],"sha256":fingerprint,"width":image.width,"height":image.height})
        event(stage="Checking photos", photo=i+1, totalPhotos=len(request["photos"]))
    similarities = [float(np.dot(a,b)) for i,a in enumerate(face_features) for b in face_features[i+1:]]
    if similarities and min(similarities) < 0.12:
        raise ValueError("The face photos may show different people. Use clear photos of the same character")
    del detector, recognizer
    gc.collect()
    import torch
    from transformers import AutoProcessor, Florence2ForConditionalGeneration
    event(stage="Loading local photo captioner")
    processor = AutoProcessor.from_pretrained(root / "caption", local_files_only=True, trust_remote_code=False, use_fast=False)
    model = Florence2ForConditionalGeneration.from_pretrained(root / "caption", local_files_only=True, dtype=torch.float32).to("mps").eval()
    for i, record in enumerate(records):
        check()
        with Image.open(record["file"]) as image:
            inputs = processor(text="<DETAILED_CAPTION>", images=image, return_tensors="pt").to("mps")
        with torch.inference_mode():
            ids = model.generate(**inputs,max_new_tokens=96,num_beams=1,do_sample=False)
        caption = processor.batch_decode(ids,skip_special_tokens=True)[0].strip()
        if not caption:
            raise ValueError("A photo could not be captioned; choose another photo")
        caption = f"A photograph of {request['trigger']}, the same person. " + caption
        Path(record["file"]).with_suffix(".txt").write_text(caption)
        record["caption"] = caption
        event(stage="Captioning photos",photo=i+1,totalPhotos=len(records))
    Path(request["manifest"]).write_text(json.dumps({"photos":records,"faceSimilarities":similarities,"captionModel":"Florence-2-base","local":True},indent=2))
    event(stage="Photos ready", prepared=True)
def train():
    import math
    from mflux.models.common.training.runner import TrainingRunner
    from mflux.models.common.training.dataset.iterator import Iterator
    from mflux.models.common.training.trainer import TrainingTrainer
    from mflux.models.flux2.training_adapter.flux2_base_training_adapter import Flux2BaseTrainingAdapter
    from mflux.utils.exceptions import StopTrainingException
    original_next = Iterator.__next__
    original_finite = TrainingTrainer._step_is_finite
    original_encode = Flux2BaseTrainingAdapter._encode_output_latents
    completed, loss, last = 0, None, time.monotonic()
    def next_batch(iterator):
        nonlocal completed, last
        completed = iterator.num_iterations
        now = time.monotonic()
        event(stage="Training",step=completed,total=request["steps"],loss=loss,secondsPerStep=round(now-last,2))
        last = now
        if stop.is_set() or completed >= request["steps"]:
            raise StopTrainingException()
        return original_next(iterator)
    def finite(value):
        nonlocal loss
        if not original_finite(value):
            raise FloatingPointError("Training produced a non-finite loss; previous checkpoints are preserved")
        loss = float(value)
        return True
    encoded = 0
    def encode(adapter, **kwargs):
        nonlocal encoded
        check()
        result = original_encode(adapter, **kwargs)
        encoded += 1
        event(stage="Encoding photos",photo=encoded,totalPhotos=request["photoCount"])
        return result
    Iterator.__next__ = next_batch
    TrainingTrainer._step_is_finite = staticmethod(finite)
    Flux2BaseTrainingAdapter._encode_output_latents = encode
    event(stage="Loading training model")
    try:
        TrainingRunner.train(config_path=None if request.get("resume") else request["config"],resume_path=request.get("resume"))
    except StopTrainingException:
        if not stop.is_set() and completed >= request["steps"]:
            event(stage="Training complete",trained=True,step=completed,loss=loss)
        else:
            event(stage="Paused",paused=True,step=completed)
    else:
        raise RuntimeError("Training ended before the requested optimizer steps")
def convert():
    import zipfile, tempfile, hashlib
    import numpy as np
    from safetensors.numpy import load_file, save_file
    with zipfile.ZipFile(request["checkpoint"]) as archive:
        names = [n for n in archive.namelist() if n.endswith("_adapter.safetensors")]
        if len(names) != 1 or archive.getinfo(names[0]).file_size > 256*1024**2:
            raise ValueError("Invalid training checkpoint")
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/"adapter.safetensors"; p.write_bytes(archive.read(names[0])); weights=load_file(p)
    if not weights or not all(np.isfinite(v).all() for v in weights.values()):
        raise ValueError("Invalid trained weights")
    if not any(np.any(v != 0) for k,v in weights.items() if ".lora_B." in k):
        raise ValueError("The adapter has no learned weights")
    # MFLUX uses a bare Linear; Diffusers and sd.cpp use a Sequential for this projection.
    import re
    converted={re.sub(r"(transformer\.transformer_blocks\.\d+\.attn\.to_out)\.",r"\1.0.",k):v for k,v in weights.items()}
    if any(not re.fullmatch(r"transformer\.transformer_blocks\.\d+\.attn\.(to_[qkv]|to_out\.0)\.lora_[AB]\.weight",k) for k in converted):
        raise ValueError("Unsupported adapter projection; do not publish partially applied weights")
    save_file(converted,request["output"],metadata={"model":"flux2-klein-base-4b","trainer":"crackedcode-mflux-0.24.0","trigger":request["trigger"]})
    event(converted=True,tensors=len(converted),sha256=hashlib.sha256(Path(request["output"]).read_bytes()).hexdigest())
def anchors():
    from PIL import Image, ImageOps
    for source,output in zip(request["photos"],request["outputs"],strict=True):
        check()
        with Image.open(source) as original:
            image=ImageOps.exif_transpose(original).convert("RGB")
        image.thumbnail((512,512))
        image.save(output)
    event(anchorsReady=True)
def generate():
    from mflux.models.flux2.variants import Flux2Klein, Flux2KleinEdit
    from mflux.models.common.config.model_config import ModelConfig
    from mflux.models.common.lora.mapping.lora_loader import LoRALoader
    original = LoRALoader._apply_lora_with_mapping
    matched = 0
    def apply(*args, **kwargs):
        nonlocal matched
        result = original(*args, **kwargs)
        if result[2] or len(result[1]) != request["tensors"]:
            raise ValueError("Not every trained character weight was applied")
        matched = len(result[1])
        return result
    LoRALoader._apply_lora_with_mapping = staticmethod(apply)
    refs=request.get("references",[])
    model_type = Flux2KleinEdit if refs else Flux2Klein
    event(stage="Loading character model")
    model=model_type(model_config=ModelConfig.from_name("flux2-klein-base-4b"),quantize=8,model_path=request["model"],lora_paths=[request["adapter"]],lora_scales=[1.0],bake_lora=False)
    if matched != request["tensors"]:
        raise ValueError("Character weights were not loaded")
    event(adapterTensors=matched)
    class Progress:
        def call_before_loop(self, **kwargs): check()
        def call_in_loop(self, t, config, **kwargs):
            check()
            event(stage="Generating character image",step=t+1,total=request["steps"])
    model.callbacks.register(Progress())
    options=dict(seed=request["seed"],prompt=request["prompt"],width=request["width"],height=request["height"],num_inference_steps=request["steps"],guidance=1.5)
    if refs: options["image_paths"]=refs
    image=model.generate_image(**options)
    check()
    image.save(request["output"], overwrite=True)
    event(generated=True,adapterTensors=matched)
def identity():
    import cv2
    import numpy as np
    vision=Path(request["models"])/"vision/models"
    detector=cv2.FaceDetectorYN.create(str(vision/"face_detection_yunet/face_detection_yunet_2023mar.onnx"),"",(640,640),0.75,0.3,5000)
    recognizer=cv2.FaceRecognizerSF.create(str(vision/"face_recognition_sface/face_recognition_sface_2021dec.onnx"),"")
    def feature(file):
        frame=cv2.imread(file)
        if frame is None: return None
        scale=min(1,1024/max(frame.shape[:2]));frame=cv2.resize(frame,(round(frame.shape[1]*scale),round(frame.shape[0]*scale)))
        detector.setInputSize((frame.shape[1],frame.shape[0]));_,faces=detector.detect(frame)
        if faces is None or len(faces)!=1:return None
        value=recognizer.feature(recognizer.alignCrop(frame,faces[0])).flatten();return value/np.linalg.norm(value)
    refs=[feature(file) for file in request["references"]];refs=[f for f in refs if f is not None]
    target=feature(request["image"])
    scores=[] if target is None else [float(np.dot(f,target)) for f in refs]
    mean=float(np.mean(scores)) if scores else None
    passed=bool(scores and max(scores)>=0.5 and mean>=0.45)
    event(identity={"passed":passed,"similarities":scores,"mean":mean,"max":max(scores) if scores else None,"method":"SFace local face diagnostic; not a body-shape or universal identity guarantee"})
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
def checkpoint():
    import zipfile
    for candidate in request["candidates"]:
        try:
            with zipfile.ZipFile(candidate) as archive:
                if sum(a.file_size for a in archive.infolist()) > 512*1024**2:
                    continue
                if archive.testzip() is not None:
                    continue
                names=archive.namelist()
                if "checkpoint.json" not in names or not any(n.endswith("_optimizer.safetensors") for n in names) or not any(n.endswith("_adapter.safetensors") for n in names):
                    continue
                json.loads(archive.read("checkpoint.json"))
            event(checkpoint=candidate)
            return
        except (OSError, ValueError, zipfile.BadZipFile):
            continue
    event(checkpoint=None)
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
    {"prepare":prepare,"train":train,"convert":convert,"assemble":assemble,"checkpoint":checkpoint,"generate":generate,"identity":identity,"anchors":anchors,"video":video,"region":region}[sys.argv[1]]()
except InterruptedError:
    event(paused=True,stage="Paused")
except Exception as error:
    event(error=str(error))
    raise

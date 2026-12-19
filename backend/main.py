import base64
import html
import io
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import List, Literal, Optional, Tuple

import httpx
import numpy as np
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, ImageFilter
from pydantic import BaseModel, Field

load_dotenv()

app = FastAPI(
    title="TubePolish API",
    description="API for YouTube Thumbnail Preview and Editing Platform",
    version="0.1.0",
)

# Comma separated list of extra allowed frontend origins. Add the deployed
# frontend URL in the hosting environment; local development ports stay allowed.
CORS_ORIGINS = list(
    dict.fromkeys(
        ["http://localhost:3000", "http://127.0.0.1:3000"]
        + [
            origin.strip().rstrip("/")
            for origin in os.getenv("CORS_ORIGINS", "").split(",")
            if origin.strip()
        ]
    )
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Background separation uses U2-Net through rembg. The lighter u2netp variant
# fits the 512 MB memory limit of a free Render web service.
REMBG_MODEL = os.getenv("REMBG_MODEL", "u2net").strip()
REMBG_THREADS = max(1, int(os.getenv("REMBG_THREADS", "1")))
_rembg_session = None
_rembg_lock = threading.Lock()
_rembg_infer_lock = threading.Lock()


def get_rembg_session():
    global _rembg_session
    if _rembg_session is not None:
        return _rembg_session
    with _rembg_lock:
        if _rembg_session is None:
            import onnxruntime as ort
            import rembg.bg as rembg_bg
            from rembg import sessions as rembg_sessions

            options = ort.SessionOptions()
            options.enable_cpu_mem_arena = False
            options.enable_mem_pattern = False
            options.intra_op_num_threads = REMBG_THREADS
            options.inter_op_num_threads = 1
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC

            session_classes = getattr(rembg_bg, "sessions_class", None) or getattr(
                rembg_sessions, "sessions_class", []
            )
            session_class = next(
                (cls for cls in session_classes if cls.name() == REMBG_MODEL), None
            )
            if session_class is None:
                raise ValueError(f"Unsupported rembg model: {REMBG_MODEL}")
            _rembg_session = session_class(REMBG_MODEL, options)
    return _rembg_session

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models"
API_REVISION = "2026-05-20"
IMAGE_MODEL = os.getenv("GEMINI_IMAGE_MODEL", "gemini-nano-banana-3")
ANALYSIS_MODELS = [
    name.strip()
    for name in os.getenv(
        "GEMINI_ANALYSIS_MODEL",
        "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-2.5-flash-lite,gemini-flash-lite-latest",
    ).split(",")
    if name.strip()
]

CLOUDFLARE_ACCOUNT_ID = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
CLOUDFLARE_API_TOKEN = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
CLOUDFLARE_MODEL = os.getenv(
    "CLOUDFLARE_IMAGE_MODEL", "@cf/black-forest-labs/flux-1-schnell"
)
CLOUDFLARE_URL = "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{model}"

# NanoBananaAPI.ai is a reseller for the same Google image models. It is much
# cheaper than Google's own paid tier, and new accounts start with free credits.
NANOBANANA_API_KEY = os.getenv("NANOBANANA_API_KEY", "").strip()
NANOBANANA_BASE_URL = os.getenv(
    "NANOBANANA_BASE_URL", "https://api.nanobananaapi.ai"
).strip().rstrip("/")
NANOBANANA_MODEL = os.getenv("NANOBANANA_IMAGE_MODEL", "gemini-nano-banana-3").strip()
NANOBANANA_PATH = os.getenv(
    "NANOBANANA_GENERATE_PATH", "/api/v1/nanobanana/generate"
).strip()
# The API requires a callback URL, but the backend polls for the result instead,
# so this value is only a placeholder.
NANOBANANA_CALLBACK_URL = os.getenv(
    "NANOBANANA_CALLBACK_URL", "https://example.com/nanobanana-callback"
).strip()
NANOBANANA_POLL_TIMEOUT = float(os.getenv("NANOBANANA_POLL_TIMEOUT_SECONDS", "180"))
# NanoBananaAPI only accepts public URLs for editing, not data URLs. The backend
# uploads the reference image to a temporary file host before submitting the task.
NANOBANANA_UPLOAD_URL = os.getenv(
    "NANOBANANA_UPLOAD_URL", "https://litterbox.catbox.moe/resources/internals/api.php"
).strip()
NANOBANANA_UPLOAD_EXPIRY = os.getenv("NANOBANANA_UPLOAD_EXPIRY", "1h").strip()
# Fallback host used when the primary temporary host refuses the upload.
# tmpfiles.org returns a page URL, so the backend reads it to get the direct file link.
NANOBANANA_UPLOAD_FALLBACK_URL = os.getenv(
    "NANOBANANA_UPLOAD_FALLBACK_URL", "https://tmpfiles.org/api/v1/upload"
).strip()

# List prices in USD, used only for the estimate shown in the UI. Google bills
# image output by tokens; these defaults are the published per-image figures for
# Nano Banana 3 at 1K and 2K, rounded by the frontend.
GEMINI_IMAGE_COST_1K = float(os.getenv("GEMINI_IMAGE_COST_1K_USD", "0.0336"))
GEMINI_IMAGE_COST_2K = float(os.getenv("GEMINI_IMAGE_COST_2K_USD", "0.0504"))
CLOUDFLARE_IMAGE_COST = float(os.getenv("CLOUDFLARE_IMAGE_COST_USD", "0"))
NANOBANANA_IMAGE_COST = float(os.getenv("NANOBANANA_IMAGE_COST_USD", "0.02"))

# The image provider is chosen automatically: NanoBananaAPI when its key is
# present, then Cloudflare. IMAGE_PROVIDER can force one of them. A single
# /generate request can still pick another provider explicitly.
#
# Google's own image models are not offered in the engine picker. The Gemini API
# key is still used for /analyze. Set IMAGE_PROVIDER=gemini to reach the Google
# image model directly; the generation code below stays in place for that.
PROVIDER = os.getenv("IMAGE_PROVIDER", "").strip().lower()
if PROVIDER not in {"gemini", "cloudflare", "nanobanana"}:
    if NANOBANANA_API_KEY:
        PROVIDER = "nanobanana"
    elif CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN:
        PROVIDER = "cloudflare"
    else:
        PROVIDER = "nanobanana"


def gemini_image_cost(image_size: str) -> float:
    return GEMINI_IMAGE_COST_2K if image_size == "2K" else GEMINI_IMAGE_COST_1K


def provider_catalog() -> List[dict]:
    return [
        {
            "id": "nanobanana",
            "label": "Nano Banana 3",
            "image_model": NANOBANANA_MODEL,
            "supports_editing": True,
            "estimated_cost_usd": NANOBANANA_IMAGE_COST,
            "ready": bool(NANOBANANA_API_KEY),
        },
        {
            "id": "cloudflare",
            "label": "Cloudflare Flux",
            "image_model": CLOUDFLARE_MODEL,
            "supports_editing": False,
            "estimated_cost_usd": CLOUDFLARE_IMAGE_COST,
            "ready": bool(CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN),
        },
    ]

THUMBNAIL_GUIDE = (
    "Design a YouTube thumbnail. Use one clear focal subject, strong contrast and a simple "
    "composition that stays readable at small size. Avoid small clutter. If the prompt "
    "contains text, render it exactly and keep it short and large. "
)

EDIT_GUIDE = (
    "Edit the provided YouTube thumbnail according to this instruction. Keep the 16:9 "
    "composition and preserve everything the instruction does not ask to change. "
)

CRITERIA = [
    {
        "key": "curiosity",
        "name": "Curiosity gap",
        "description": "How the title and thumbnail create interest while still matching the video.",
        "weight": 0.30,
    },
    {
        "key": "glance",
        "name": "Glance test",
        "description": "Whether the main idea and any thumbnail text are clear at feed size.",
        "weight": 0.25,
    },
    {
        "key": "simplicity",
        "name": "Simplicity & focus",
        "description": "How clearly the main subject stands apart from other visual details.",
        "weight": 0.20,
    },
    {
        "key": "contrast",
        "name": "Standing out",
        "description": "Whether contrast and colour help the thumbnail catch the eye in a feed.",
        "weight": 0.25,
    },
]
CRITERIA_BY_KEY = {item["key"]: item for item in CRITERIA}
CRITERION_KEYS = [item["key"] for item in CRITERIA]

ANALYSIS_SCHEMA = {
    "type": "object",
    "properties": {
        "criteria": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "key": {"type": "string", "enum": CRITERION_KEYS},
                    "score": {"type": "integer"},
                    "pros": {"type": "array", "items": {"type": "string"}},
                    "cons": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["key", "score", "pros", "cons"],
            },
        },
        "points": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "criterion": {"type": "string", "enum": CRITERION_KEYS},
                    "x": {"type": "integer", "description": "Horizontal position in percent, 0 to 100"},
                    "y": {"type": "integer", "description": "Vertical position in percent, 0 to 100"},
                    "label": {"type": "string"},
                    "comment": {"type": "string"},
                    "sentiment": {"type": "string", "enum": ["good", "bad"]},
                },
                "required": ["criterion", "x", "y", "label", "comment", "sentiment"],
            },
        },
        "titleSegments": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "sentiment": {"type": "string", "enum": ["good", "bad", "neutral"]},
                    "label": {"type": "string"},
                    "comment": {"type": "string"},
                },
                "required": ["text", "sentiment", "label", "comment"],
            },
        },
    },
    "required": ["criteria", "points", "titleSegments"],
}


class GenerateRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=2000)
    variants: int = Field(default=1, ge=1, le=3)
    aspect_ratio: str = Field(default="16:9", pattern=r"^\d{1,2}:\d{1,2}$")
    image_size: Literal["1K", "2K"] = "1K"
    provider: Optional[Literal["gemini", "cloudflare", "nanobanana"]] = Field(
        default=None,
        description="Image provider for this request. Defaults to IMAGE_PROVIDER or the server choice.",
    )
    reference_image: Optional[str] = Field(
        default=None,
        description="Data URL of the thumbnail to edit, for example data:image/png;base64,...",
    )


class GeneratedImage(BaseModel):
    data_url: str


class GenerateResponse(BaseModel):
    images: List[GeneratedImage]
    model: str
    provider: str
    estimated_cost_usd: float


class AnalyzeRequest(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    image: str = Field(description="Data URL of the thumbnail, for example data:image/jpeg;base64,...")


class CriterionResult(BaseModel):
    key: str
    name: str
    description: str
    score: int
    pros: List[str]
    cons: List[str]


class PointOfInterest(BaseModel):
    id: str
    criterion: str
    x: float
    y: float
    label: str
    comment: str
    sentiment: Literal["good", "bad"]


class TitleSegment(BaseModel):
    text: str
    sentiment: Optional[Literal["good", "bad"]]
    label: str
    comment: str


class ImageMetrics(BaseModel):
    width: int
    height: int
    aspect_ratio: float
    brightness: float
    contrast: float
    saturation: float
    edge_density: float
    colorfulness: float
    contrast_at_feed_size: float


class AnalyzeResponse(BaseModel):
    criteria: List[CriterionResult]
    points: List[PointOfInterest]
    titleSegments: List[TitleSegment]
    total: int
    model: str
    metrics: ImageMetrics


class SeparateBackgroundRequest(BaseModel):
    image: str = Field(description="Data URL of the thumbnail, for example data:image/jpeg;base64,...")


class SeparateBackgroundResponse(BaseModel):
    foreground: str = Field(description="Data URL of the foreground PNG cutout with transparent background")


def split_data_url(value: str) -> Tuple[str, str]:
    if not value.startswith("data:") or "," not in value:
        raise HTTPException(status_code=400, detail="image must be a data URL")
    header, data = value.split(",", 1)
    mime_type = header[5:].split(";")[0] or "image/png"
    if not mime_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="image must be an image")
    return mime_type, data


def decode_image(value: str) -> Tuple[str, Image.Image]:
    mime_type, data = split_data_url(value)
    try:
        raw = base64.b64decode(data)
        image = Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception:
        raise HTTPException(status_code=400, detail="image could not be decoded")
    return mime_type, image


def measure_image(image: Image.Image) -> dict:
    """Deterministic measurements used as evidence in the model prompt."""
    width, height = image.size
    gray = np.asarray(image.convert("L"), dtype=np.float32) / 255.0
    rgb = np.asarray(image, dtype=np.float32) / 255.0

    brightness = float(gray.mean())
    contrast = float(gray.std())

    max_channel = rgb.max(axis=2)
    min_channel = rgb.min(axis=2)
    saturation = float(np.mean((max_channel - min_channel) / np.clip(max_channel, 1e-6, None)))

    edges = np.asarray(image.convert("L").filter(ImageFilter.FIND_EDGES), dtype=np.float32) / 255.0
    edge_density = float((edges > 0.12).mean())

    red, green, blue = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    rg = red - green
    yb = 0.5 * (red + green) - blue
    colorfulness = float(
        np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2)
    )

    small = image.resize((320, 180))
    small_gray = np.asarray(small.convert("L"), dtype=np.float32) / 255.0
    small_contrast = float(small_gray.std())

    return {
        "width": width,
        "height": height,
        "aspect_ratio": round(width / height, 2),
        "brightness": round(brightness, 3),
        "contrast": round(contrast, 3),
        "saturation": round(saturation, 3),
        "edge_density": round(edge_density, 3),
        "colorfulness": round(colorfulness, 3),
        "contrast_at_feed_size": round(small_contrast, 3),
    }


def build_analysis_prompt(title: str, metrics: dict) -> str:
    criteria_text = "\n".join(
        f"- {item['key']} ({item['name']}): {item['description']}" for item in CRITERIA
    )
    return f"""You are evaluating a YouTube thumbnail for an engineering thesis prototype.
Judge the thumbnail image together with the video title below.

Video title: "{title}"

Criteria:
{criteria_text}

Measured image properties (0 to 1 unless noted):
- brightness {metrics['brightness']}, RMS contrast {metrics['contrast']}
- mean saturation {metrics['saturation']}, colourfulness {metrics['colorfulness']}
- edge density {metrics['edge_density']}
- contrast after downscaling to 320x180 (feed size) {metrics['contrast_at_feed_size']}
- resolution {metrics['width']}x{metrics['height']}, aspect ratio {metrics['aspect_ratio']}

Rules:
1. Score every criterion from 0 to 100. 50 is average, 80 or more means clearly strong, 30 or less means clearly weak. Use the measured properties as evidence, not as the whole answer.
2. Give one or two short pros and one or two short cons per criterion. Each sentence must point at something visible or at a specific word of the title. No generic advice.
3. Return two to four points of interest. Give each position as a whole number percentage: x is the distance from the left edge and y from the top edge, both 0 to 100. The point must land on the element you describe.
4. Split the title into two to four consecutive segments that together reproduce the title exactly. Mark each segment good, bad or neutral for the curiosity gap.
5. Write in English, in plain sentences, at most 20 words per sentence.
6. Do not predict a click-through rate and do not mention CTR. The score is a judgement of the four criteria only.
7. If the image has no readable text, do not invent it."""


def call_analysis_model(api_key: str, prompt: str, mime_type: str, data: str) -> Tuple[dict, str]:
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": mime_type, "data": data}},
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
            "responseSchema": ANALYSIS_SCHEMA,
        },
    }
    headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}

    last_detail = None
    with httpx.Client(timeout=120) as client:
        for attempt in range(2):
            for model in ANALYSIS_MODELS:
                url = f"{GEMINI_MODELS_URL}/{model}:generateContent"
                try:
                    response = client.post(url, headers=headers, json=payload)
                except httpx.HTTPError:
                    last_detail = f"{model} did not respond in time"
                    continue

                if response.status_code >= 400:
                    try:
                        last_detail = response.json().get("error", {}).get("message")
                    except ValueError:
                        last_detail = None
                    # Try the next model only when the current one is unavailable or busy.
                    # 404 means the model name is retired for this key, so fall through too.
                    if response.status_code in {404, 429, 500, 502, 503, 504}:
                        continue
                    raise HTTPException(
                        status_code=502,
                        detail=last_detail or f"Analysis failed with status {response.status_code}",
                    )

                body = response.json()
                candidates = body.get("candidates") or []
                parts = (candidates[0].get("content", {}).get("parts") if candidates else None) or []
                text = "".join(part.get("text", "") for part in parts)
                if not text:
                    last_detail = "The analysis model returned no content"
                    continue

                try:
                    return json.loads(text), body.get("modelVersion", model)
                except ValueError:
                    last_detail = "The analysis model returned invalid JSON"
                    continue
            # The free tier rejects bursts with a demand error, so wait briefly and retry once.
            time.sleep(1.5)

    raise HTTPException(
        status_code=502,
        detail=last_detail or "The analysis model is unavailable, try again in a moment",
    )


def normalise_analysis(raw: dict) -> Tuple[List[CriterionResult], List[PointOfInterest], List[TitleSegment], int]:
    raw_criteria = {item.get("key"): item for item in raw.get("criteria", []) if isinstance(item, dict)}
    criteria: List[CriterionResult] = []
    for item in CRITERIA:
        result = raw_criteria.get(item["key"])
        if not result:
            raise HTTPException(status_code=502, detail=f"The analysis is missing the {item['key']} criterion")
        score = max(0, min(100, int(result.get("score", 0))))
        criteria.append(
            CriterionResult(
                key=item["key"],
                name=item["name"],
                description=item["description"],
                score=score,
                pros=[str(text).strip() for text in result.get("pros", []) if str(text).strip()][:3],
                cons=[str(text).strip() for text in result.get("cons", []) if str(text).strip()][:3],
            )
        )

    points: List[PointOfInterest] = []
    for index, item in enumerate(raw.get("points", [])):
        if not isinstance(item, dict):
            continue
        criterion = item.get("criterion")
        if criterion not in CRITERIA_BY_KEY:
            criterion = "simplicity"
        sentiment = item.get("sentiment")
        points.append(
            PointOfInterest(
                id=f"point-{index}",
                criterion=criterion,
                x=max(0.0, min(1.0, float(item.get("x", 50)) / 100)),
                y=max(0.0, min(1.0, float(item.get("y", 50)) / 100)),
                label=str(item.get("label", "")).strip()[:60],
                comment=str(item.get("comment", "")).strip(),
                sentiment="bad" if sentiment == "bad" else "good",
            )
        )

    title_segments: List[TitleSegment] = []
    for item in raw.get("titleSegments", []):
        if not isinstance(item, dict):
            continue
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        sentiment = item.get("sentiment")
        title_segments.append(
            TitleSegment(
                text=text,
                sentiment=sentiment if sentiment in {"good", "bad"} else None,
                label=str(item.get("label", "")).strip()[:60],
                comment=str(item.get("comment", "")).strip(),
            )
        )

    weighted = sum(criterion.score * CRITERIA_BY_KEY[criterion.key]["weight"] for criterion in criteria)
    # Round half up so that 58.5 becomes 59, which is what readers expect.
    total = int(weighted + 0.5)
    return criteria, points[:5], title_segments[:5], total


def build_payload(request: GenerateRequest) -> dict:
    reference = split_data_url(request.reference_image) if request.reference_image else None
    guide = EDIT_GUIDE if reference else THUMBNAIL_GUIDE
    parts: list = [{"text": guide + request.prompt.strip()}]
    if reference:
        mime_type, data = reference
        parts.append({"inline_data": {"mime_type": mime_type, "data": data}})

    return {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {
                "aspectRatio": request.aspect_ratio,
                "imageSize": request.image_size,
            },
        },
    }


def request_image(api_key: str, payload: dict) -> GeneratedImage:
    headers = {
        "x-goog-api-key": api_key,
        "Content-Type": "application/json",
    }
    url = f"{GEMINI_MODELS_URL}/{IMAGE_MODEL}:generateContent"
    with httpx.Client(timeout=180) as client:
        response = client.post(url, headers=headers, json=payload)

    if response.status_code >= 400:
        try:
            error = response.json().get("error", {})
        except ValueError:
            error = {}
        detail = error.get("message") or f"Image generation failed with status {response.status_code}"
        if response.status_code == 429:
            google_message = (error.get("message") or "").split("\n")[0].strip()
            detail = (
                "Gemini image generation is blocked for this API key. The free tier has no quota "
                "for image models, so enable billing in the Google Cloud project or switch the "
                "engine to Cloudflare Flux."
            )
            if google_message:
                detail = f"{detail} Google said: {google_message}"
        raise HTTPException(status_code=502, detail=detail)

    try:
        body = response.json()
    except ValueError:
        raise HTTPException(status_code=502, detail="The model returned an unreadable response")

    candidates = body.get("candidates") or []
    parts = (candidates[0].get("content", {}).get("parts") if candidates else None) or []
    for part in parts:
        inline_data = part.get("inlineData") or part.get("inline_data")
        if inline_data and inline_data.get("data"):
            mime_type = inline_data.get("mimeType") or inline_data.get("mime_type") or "image/jpeg"
            return GeneratedImage(data_url=f"data:{mime_type};base64,{inline_data['data']}")

    raise HTTPException(status_code=502, detail="The Gemini model returned no image")


def sniff_mime(raw: bytes) -> str:
    if raw.startswith(b"\xff\xd8"):
        return "image/jpeg"
    if raw.startswith(b"\x89PNG"):
        return "image/png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def crop_to_aspect(raw_bytes: bytes, aspect_ratio: str) -> Tuple[str, str]:
    """Crops an image (e.g. 1024x1024 Flux output) to the requested aspect ratio like 16:9."""
    mime = sniff_mime(raw_bytes)
    try:
        w_ratio, h_ratio = [int(x) for x in aspect_ratio.split(":")]
        target_aspect = w_ratio / h_ratio
        image = Image.open(io.BytesIO(raw_bytes))
        img_aspect = image.width / image.height
        if abs(img_aspect - target_aspect) >= 0.02:
            if img_aspect > target_aspect:
                new_width = round(image.height * target_aspect)
                left = (image.width - new_width) // 2
                image = image.crop((left, 0, left + new_width, image.height))
            else:
                new_height = round(image.width / target_aspect)
                top = (image.height - new_height) // 2
                image = image.crop((0, top, image.width, top + new_height))
            buf = io.BytesIO()
            fmt = "JPEG" if mime == "image/jpeg" else ("PNG" if mime == "image/png" else "WEBP")
            image.save(buf, format=fmt, quality=95)
            raw_bytes = buf.getvalue()
    except Exception:
        pass
    b64 = base64.b64encode(raw_bytes).decode()
    return sniff_mime(raw_bytes), b64


def cloudflare_size(aspect_ratio: str) -> Tuple[int, int]:
    width_units, height_units = aspect_ratio.split(":")
    width = 1280
    height = max(256, min(2048, round(width * int(height_units) / int(width_units))))
    return width, height


def request_cloudflare_image(prompt: str, aspect_ratio: str) -> GeneratedImage:
    url = CLOUDFLARE_URL.format(account=CLOUDFLARE_ACCOUNT_ID, model=CLOUDFLARE_MODEL)
    headers = {"Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}", "Content-Type": "application/json"}

    is_flux = "flux" in CLOUDFLARE_MODEL.lower()
    if is_flux:
        body = {"prompt": prompt, "steps": 4}
    else:
        width, height = cloudflare_size(aspect_ratio)
        body = {"prompt": prompt, "width": width, "height": height}

    with httpx.Client(timeout=180) as client:
        response = client.post(url, headers=headers, json=body)

    content_type = response.headers.get("content-type", "")

    # The image models return the picture itself, not a JSON envelope.
    if response.status_code < 400 and content_type.startswith("image/"):
        mime, b64 = crop_to_aspect(response.content, aspect_ratio)
        return GeneratedImage(data_url=f"data:{mime};base64,{b64}")

    try:
        payload = response.json()
    except ValueError:
        payload = {}

    if response.status_code >= 400 or not payload.get("success", False):
        errors = payload.get("errors") or []
        detail = errors[0].get("message") if errors else None
        raise HTTPException(
            status_code=502,
            detail=detail or f"Image generation failed with status {response.status_code}",
        )

    b64 = (payload.get("result") or {}).get("image")
    if not b64:
        raise HTTPException(status_code=502, detail="The provider returned no image")

    raw = base64.b64decode(b64)
    mime, b64_cropped = crop_to_aspect(raw, aspect_ratio)
    return GeneratedImage(data_url=f"data:{mime};base64,{b64_cropped}")


NANOBANANA_RATIOS = {
    "1:1",
    "9:16",
    "16:9",
    "3:4",
    "4:3",
    "3:2",
    "2:3",
    "5:4",
    "4:5",
    "21:9",
}


def nanobanana_ratio(aspect_ratio: str) -> str:
    return aspect_ratio if aspect_ratio in NANOBANANA_RATIOS else "16:9"


def download_image(url: str) -> GeneratedImage:
    with httpx.Client(timeout=120, follow_redirects=True) as client:
        response = client.get(url)

    if response.status_code >= 400 or not response.content:
        raise HTTPException(
            status_code=502,
            detail=f"Could not download the generated image (status {response.status_code})",
        )

    mime = sniff_mime(response.content)
    b64 = base64.b64encode(response.content).decode()
    return GeneratedImage(data_url=f"data:{mime};base64,{b64}")


def upload_to_primary_host(raw: bytes, mime_type: str, extension: str) -> Optional[str]:
    try:
        with httpx.Client(timeout=120) as client:
            response = client.post(
                NANOBANANA_UPLOAD_URL,
                data={"reqtype": "fileupload", "time": NANOBANANA_UPLOAD_EXPIRY},
                files={"fileToUpload": (f"reference.{extension}", raw, mime_type)},
            )
    except httpx.HTTPError:
        return None

    url = response.text.strip()
    if response.status_code >= 400 or not url.startswith("http"):
        return None
    return url


def upload_to_fallback_host(raw: bytes, mime_type: str, extension: str) -> Optional[str]:
    try:
        with httpx.Client(timeout=120, follow_redirects=True) as client:
            response = client.post(
                NANOBANANA_UPLOAD_FALLBACK_URL,
                files={"file": (f"reference.{extension}", raw, mime_type)},
            )
            try:
                page_url = ((response.json() or {}).get("data") or {}).get("url", "")
            except ValueError:
                page_url = ""
            if response.status_code >= 400 or not page_url.startswith("http"):
                return None

            # The upload endpoint returns a viewer page. The direct download link
            # is inside that page and includes a short-lived signature.
            page = client.get(page_url)
            match = re.search(r"https://tmpfiles\.org/dl/[^\"'<> ]+", page.text)
            if page.status_code >= 400 or not match:
                return None
            return html.unescape(match.group(0))
    except httpx.HTTPError:
        return None


def upload_reference_image(reference_image: str) -> str:
    """Publishes the reference image on a temporary host and returns its URL."""
    mime_type, data = split_data_url(reference_image)
    try:
        raw = base64.b64decode(data)
    except ValueError:
        raise HTTPException(status_code=400, detail="reference image could not be decoded")

    extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}.get(
        mime_type, "png"
    )
    url = upload_to_primary_host(raw, mime_type, extension)
    if not url:
        url = upload_to_fallback_host(raw, mime_type, extension)
    if not url:
        raise HTTPException(
            status_code=502,
            detail="Could not upload the reference image for editing",
        )
    return url


def request_nanobanana_image(
    prompt: str, aspect_ratio: str, reference_url: Optional[str]
) -> GeneratedImage:
    """Submits a task to NanoBananaAPI.ai and polls until the image is ready."""
    if not NANOBANANA_API_KEY:
        raise HTTPException(
            status_code=503, detail="NANOBANANA_API_KEY is not set on the backend"
        )

    headers = {
        "Authorization": f"Bearer {NANOBANANA_API_KEY}",
        "Content-Type": "application/json",
    }
    body: dict = {
        "prompt": prompt,
        "type": "IMAGETOIAMGE" if reference_url else "TEXTTOIAMGE",
        "image_size": nanobanana_ratio(aspect_ratio),
        "callBackUrl": NANOBANANA_CALLBACK_URL,
    }
    if reference_url:
        body["imageUrls"] = [reference_url]

    with httpx.Client(timeout=120) as client:
        response = client.post(
            f"{NANOBANANA_BASE_URL}{NANOBANANA_PATH}", headers=headers, json=body
        )
        try:
            payload = response.json()
        except ValueError:
            payload = {}

        if response.status_code >= 400 or payload.get("code") != 200:
            detail = payload.get("msg") or (
                f"NanoBanana API rejected the request with status {response.status_code}"
            )
            if response.status_code in {401, 403}:
                detail = (
                    "NanoBanana API key is missing, invalid, or out of credits. "
                    "Check NANOBANANA_API_KEY and the credit balance."
                )
            raise HTTPException(status_code=502, detail=detail)

        task_id = (payload.get("data") or {}).get("taskId")
        if not task_id:
            raise HTTPException(
                status_code=502, detail="NanoBanana API did not return a task id"
            )

        deadline = time.time() + NANOBANANA_POLL_TIMEOUT
        result_url = None
        while time.time() < deadline:
            time.sleep(2)
            record = client.get(
                f"{NANOBANANA_BASE_URL}/api/v1/nanobanana/record-info",
                headers=headers,
                params={"taskId": task_id},
            )
            try:
                record_payload = record.json()
            except ValueError:
                record_payload = {}

            info = record_payload.get("data") or {}
            flag = info.get("successFlag")
            if flag == 1:
                result_url = (info.get("response") or {}).get("resultImageUrl")
                break
            if flag in {2, 3}:
                raise HTTPException(
                    status_code=502,
                    detail=info.get("errorMessage") or "NanoBanana generation failed",
                )

    if not result_url:
        raise HTTPException(status_code=504, detail="NanoBanana generation timed out")

    return download_image(result_url)


@app.get("/")
def read_root():
    return {"message": "Welcome to the TubePolish API"}


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.get("/config")
def read_config():
    providers = provider_catalog()
    selected = next((item for item in providers if item["id"] == PROVIDER), None)
    if selected is None:
        selected = next((item for item in providers if item["ready"]), providers[0])
    return {
        "provider": selected["id"],
        "image_model": selected["image_model"],
        "providers": providers,
        "generation_ready": selected["ready"],
        "analysis_provider": "gemini",
        "analysis_models": ANALYSIS_MODELS,
        "analysis_ready": bool(os.getenv("GEMINI_API_KEY")),
        "ready": selected["ready"],
        "supports_editing": selected["supports_editing"],
        "background_separation_ready": True,
        "max_variants": 3,
    }


@app.post("/separate-background", response_model=SeparateBackgroundResponse)
def separate_background(request: SeparateBackgroundRequest):
    _, image = decode_image(request.image)
    try:
        from rembg import remove
        session = get_rembg_session()
        with _rembg_infer_lock:
            cutout = remove(image, session=session)
        buf = io.BytesIO()
        cutout.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        return SeparateBackgroundResponse(foreground=f"data:image/png;base64,{b64}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to separate background: {str(exc)}")


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze_thumbnail(request: AnalyzeRequest):
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY is not set on the backend")

    mime_type, image = decode_image(request.image)
    metrics = measure_image(image)
    prompt = build_analysis_prompt(request.title, metrics)
    raw, model = call_analysis_model(api_key, prompt, mime_type, split_data_url(request.image)[1])
    criteria, points, title_segments, total = normalise_analysis(raw)

    return AnalyzeResponse(
        criteria=criteria,
        points=points,
        titleSegments=title_segments,
        total=total,
        model=model,
        metrics=ImageMetrics(**metrics),
    )


@app.post("/generate", response_model=GenerateResponse)
def generate_images(request: GenerateRequest):
    provider = request.provider or PROVIDER

    if request.reference_image and provider not in {"gemini", "nanobanana"}:
        raise HTTPException(
            status_code=400,
            detail=(
                "Editing an existing thumbnail needs an image model that accepts a reference "
                "image. Switch the engine to Nano Banana, or uncheck the edit option."
            ),
        )

    if provider == "nanobanana":
        if not NANOBANANA_API_KEY:
            raise HTTPException(
                status_code=503,
                detail="NANOBANANA_API_KEY is not set on the backend",
            )
        guide = EDIT_GUIDE if request.reference_image else THUMBNAIL_GUIDE
        prompt = guide + request.prompt.strip()
        reference_url = None
        if request.reference_image:
            reference_url = (
                request.reference_image
                if request.reference_image.startswith(("http://", "https://"))
                else upload_reference_image(request.reference_image)
            )
        with ThreadPoolExecutor(max_workers=request.variants) as pool:
            images = list(
                pool.map(
                    lambda _: request_nanobanana_image(
                        prompt, request.aspect_ratio, reference_url
                    ),
                    range(request.variants),
                )
            )
        return GenerateResponse(
            images=images,
            model=NANOBANANA_MODEL,
            provider=provider,
            estimated_cost_usd=NANOBANANA_IMAGE_COST * request.variants,
        )

    if provider == "cloudflare":
        if not (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN):
            raise HTTPException(
                status_code=503,
                detail="CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is not set on the backend",
            )
        prompt = THUMBNAIL_GUIDE + request.prompt.strip()
        with ThreadPoolExecutor(max_workers=request.variants) as pool:
            images = list(
                pool.map(
                    lambda _: request_cloudflare_image(prompt, request.aspect_ratio),
                    range(request.variants),
                )
            )
        return GenerateResponse(
            images=images,
            model=CLOUDFLARE_MODEL,
            provider=provider,
            estimated_cost_usd=CLOUDFLARE_IMAGE_COST * request.variants,
        )

    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not set on the backend",
        )

    payload = build_payload(request)
    with ThreadPoolExecutor(max_workers=request.variants) as pool:
        images = list(pool.map(lambda _: request_image(api_key, payload), range(request.variants)))

    return GenerateResponse(
        images=images,
        model=IMAGE_MODEL,
        provider=provider,
        estimated_cost_usd=gemini_image_cost(request.image_size) * request.variants,
    )

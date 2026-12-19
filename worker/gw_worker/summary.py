"""Short plain-English summary per district.

Always produced from a template using the computed numbers. If GEMINI_API_KEY is set, Gemini
rewrites it more naturally; the rewrite is rejected if it contains any number that was not in
the template, so the LLM cannot invent figures.
"""

from __future__ import annotations

import json
import os
import re
import urllib.request

import pandas as pd

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")


def template_summary(district: str, rows: pd.DataFrame) -> str:
    counts = rows["risk_level"].value_counts()
    known = rows.dropna(subset=["trend_m_per_year"])
    parts = [f"{district}: {len(rows)} wells monitored"]
    status = ", ".join(f"{int(counts[k])} {k}" for k in ("critical", "watch", "safe", "unknown") if counts.get(k, 0))
    parts[0] += f" ({status})."
    if not known.empty:
        avg_depth = known["latest_mbgl"].mean()
        avg_trend = known["trend_m_per_year"].mean()
        direction = "deeper" if avg_trend >= 0 else "shallower"
        parts.append(
            f"Water is on average {avg_depth:.1f} m below ground "
            f"and getting {abs(avg_trend):.2f} m {direction} per year."
        )
        worst = known.sort_values("trend_m_per_year", ascending=False).iloc[0]
        if worst["trend_m_per_year"] > 0:
            parts.append(f"Fastest decline: {worst['name']} at {worst['trend_m_per_year']:.2f} m per year.")
    faulty = int(rows["faulty_sensor"].sum())
    if faulty:
        parts.append(
            f"{faulty} sensor needs a field check." if faulty == 1 else f"{faulty} sensors need a field check."
        )
    return " ".join(parts)


def _numbers(text: str) -> set[str]:
    return {n.rstrip("0").rstrip(".") if "." in n else n for n in NUMBER_RE.findall(text)}


def gemini_rewrite(text: str, api_key: str, model: str = "gemini-2.5-flash", timeout: float = 20) -> str | None:
    prompt = (
        "Rewrite this groundwater status note for a district water officer in two short, plain sentences. "
        "Use only the facts and numbers given; do not add any new numbers or advice.\n\n" + text
    )
    body = json.dumps(
        {"contents": [{"role": "user", "parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0.2}}
    ).encode()
    request = urllib.request.Request(
        GEMINI_URL.format(model=model),
        data=body,
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.load(response)
        result = "".join(p.get("text", "") for p in payload["candidates"][0]["content"]["parts"]).strip()
    except Exception:
        return None
    if not result or not _numbers(result) <= _numbers(text):
        return None
    return result


def district_summaries(risk: pd.DataFrame, stations: pd.DataFrame) -> pd.DataFrame:
    merged = risk.merge(stations[["id", "name", "district"]], left_on="station_id", right_on="id")
    api_key = os.getenv("GEMINI_API_KEY", "")
    rows = []
    for district, group in merged.groupby("district"):
        text = template_summary(district, group)
        rewritten = gemini_rewrite(text, api_key) if api_key else None
        rows.append(
            {"district": district, "summary": rewritten or text, "generated_by": "gemini" if rewritten else "template"}
        )
    return pd.DataFrame(rows)

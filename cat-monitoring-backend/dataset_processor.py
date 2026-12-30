"""
Dataset Processor for Cat Behavior Knowledge Base
Loads the HuggingFace dataset AND embeds body-language expert knowledge
from Cat-Emotional-Analysis (github.com/Arwa-Fawzy/Cat-Emotional-Analysis)
then converts everything to behavior_data.json for the Node.js backend.

Sources merged:
  1. HuggingFace CurlyCr8tive/cat-behavior-dataset  — general behavior records
  2. Cat-Emotional-Analysis body language tables      — eye/tail/mouth indicators

Usage:
  pip install -r requirements.txt
  huggingface-cli login          # only needed for gated datasets
  python dataset_processor.py
"""

import json
import os
import sys
import pandas as pd
from dotenv import load_dotenv

load_dotenv()

DATASET_PATH = "hf://datasets/CurlyCr8tive/cat-behavior-dataset/cat_behavior_expert_knowledge_grouped.csv"
OUTPUT_FILE = os.path.join(os.path.dirname(__file__), "behavior_data.json")

# Map severity keywords in descriptions to alert levels
SEVERITY_KEYWORDS = {
    "critical": ["emergency", "seizure", "collapse", "unconscious", "severe"],
    "warning": ["distress", "aggressive", "hiding", "abnormal", "concern", "vet", "unusual"],
}


def determine_severity(text: str) -> str:
    """Infer severity level from free-text description/recommendation."""
    if not isinstance(text, str):
        return "normal"
    lower = text.lower()
    for level, keywords in SEVERITY_KEYWORDS.items():
        if any(kw in lower for kw in keywords):
            return level
    return "normal"


def parse_list_field(value) -> list:
    """
    Convert a string field that may be a comma-separated list or
    JSON array string into a Python list.
    """
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    if not isinstance(value, str) or not value.strip():
        return []
    text = value.strip()
    # Try JSON array
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            return [str(v).strip() for v in parsed if str(v).strip()]
        except json.JSONDecodeError:
            pass
    # Comma-separated
    return [item.strip() for item in text.split(",") if item.strip()]


def load_dataset_from_huggingface() -> pd.DataFrame:
    """Load the dataset directly from HuggingFace."""
    print(f"Loading dataset from: {DATASET_PATH}")
    df = pd.read_csv(DATASET_PATH)
    print(f"Loaded {len(df)} rows, columns: {list(df.columns)}")
    return df


def normalize_columns(df: pd.DataFrame) -> pd.DataFrame:
    """
    Normalize column names to lowercase with underscores.
    The dataset may have varied column naming.
    """
    df.columns = [c.strip().lower().replace(" ", "_") for c in df.columns]
    return df


def map_to_behavior_record(row: pd.Series) -> dict:
    """
    Map a dataset row to the behavior knowledge schema expected by the backend:
    {
      behavior: str,
      group: str,
      description: str,
      indicators: [str],
      recommendation: str,
      severity: 'normal' | 'warning' | 'critical'
    }
    """
    # Try common column name variants for each field
    def get(keys, default=""):
        for k in keys:
            if k in row.index and pd.notna(row[k]) and str(row[k]).strip():
                return str(row[k]).strip()
        return default

    behavior = get(["behavior", "behaviour", "behavior_name", "name", "activity"])
    group = get(["group", "category", "behavior_group", "type"])
    description = get(["description", "behavior_description", "desc", "details"])
    indicators_raw = get(["indicators", "signs", "symptoms", "behavioral_signs"])
    recommendation = get(["recommendation", "advice", "action", "response", "what_to_do"])
    severity_raw = get(["severity", "alert_level", "level"])

    # Determine severity
    if severity_raw in ("normal", "warning", "critical"):
        severity = severity_raw
    else:
        combined_text = f"{description} {recommendation}"
        severity = determine_severity(combined_text)

    return {
        "behavior": behavior.lower().replace(" ", "_") if behavior else "unknown",
        "group": group or "general",
        "description": description or "No description available",
        "indicators": parse_list_field(indicators_raw),
        "recommendation": recommendation or "Monitor the cat",
        "severity": severity,
    }


def process_dataset(df: pd.DataFrame) -> list:
    """Process all rows and return deduplicated list of behavior records."""
    df = normalize_columns(df)
    records = []
    seen = set()

    for _, row in df.iterrows():
        record = map_to_behavior_record(row)
        if not record["behavior"] or record["behavior"] in seen:
            continue
        seen.add(record["behavior"])
        records.append(record)

    print(f"Processed {len(records)} unique behavior records")
    return records


def save_output(records: list):
    """Write behavior records to JSON file for the Node.js backend."""
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        json.dump(records, f, indent=2, ensure_ascii=False)
    print(f"Saved to: {OUTPUT_FILE}")


def print_summary(records: list):
    """Print a summary of processed records."""
    severity_counts = {"normal": 0, "warning": 0, "critical": 0}
    groups = {}
    for r in records:
        severity_counts[r["severity"]] = severity_counts.get(r["severity"], 0) + 1
        groups[r["group"]] = groups.get(r["group"], 0) + 1

    print("\n=== Behavior Knowledge Summary ===")
    print(f"Total behaviors: {len(records)}")
    print(f"Severity breakdown: {severity_counts}")
    print(f"Groups: {groups}")
    print("\nSample records:")
    for r in records[:3]:
        print(f"  [{r['severity'].upper()}] {r['behavior']} ({r['group']})")
        print(f"    {r['description'][:80]}...")
    print("==================================\n")


# ── Cat-Emotional-Analysis body language knowledge ───────────────────────────
# Source: github.com/Arwa-Fawzy/Cat-Emotional-Analysis
# Compiled from the expert knowledge tables (eyes, tail, mouth) shown in the paper.

BODY_LANGUAGE_RECORDS = [
    # ── Eye shapes ──────────────────────────────────────────────────────────
    {
        "behavior": "half_closed_eyes",
        "group": "body_language_eyes",
        "description": "Cat has half-closed, relaxed eyes — a sign of trust and contentment.",
        "indicators": ["half-closed eyelids", "slow blinking", "relaxed facial muscles"],
        "recommendation": "Cat is very relaxed and peaceful. This is a healthy, happy state.",
        "severity": "normal",
    },
    {
        "behavior": "wide_eyes",
        "group": "body_language_eyes",
        "description": "Cat has wide-open, dilated eyes — indicates excitement or playfulness.",
        "indicators": ["fully dilated pupils", "wide open eyes", "alert posture"],
        "recommendation": "Cat is excited and playful. Provide enrichment or play session.",
        "severity": "normal",
    },
    {
        "behavior": "narrowed_eyes",
        "group": "body_language_eyes",
        "description": "Cat has narrowed, slitted eyes — indicates anger or aggression.",
        "indicators": ["narrowed slitted eyes", "constricted pupils", "tense body", "flattened ears"],
        "recommendation": "Cat is angry and may be about to fight another cat. Separate cats and give space.",
        "severity": "warning",
    },
    # ── Tail positions ───────────────────────────────────────────────────────
    {
        "behavior": "tail_straight_up",
        "group": "body_language_tail",
        "description": "Cat holds tail straight up — a clear sign of friendliness and confidence.",
        "indicators": ["vertical tail", "tail pointing upward", "relaxed walk"],
        "recommendation": "Cat is in a friendly, confident mood. Great time for interaction.",
        "severity": "normal",
    },
    {
        "behavior": "tail_close_to_legs",
        "group": "body_language_tail",
        "description": "Cat holds tail straight but close to its legs — indicates aggression.",
        "indicators": ["tail held down close to body", "stiff posture", "tense muscles"],
        "recommendation": "Cat may be aggressive. Avoid approaching and give the cat space.",
        "severity": "warning",
    },
    {
        "behavior": "tail_slightly_drooping",
        "group": "body_language_tail",
        "description": "Cat tail is slightly drooping or horizontal — indicates a relaxed or confident state.",
        "indicators": ["tail held horizontally", "slightly drooping tail", "calm gait"],
        "recommendation": "Cat is relaxed or confident. Normal healthy behavior.",
        "severity": "normal",
    },
    # ── Mouth / vocalization ─────────────────────────────────────────────────
    {
        "behavior": "mouth_gaping_open",
        "group": "body_language_mouth",
        "description": "Cat gapes with mouth completely open — can signal anger or detecting a bad smell (Flehmen response).",
        "indicators": ["wide open mouth", "exposed teeth", "frozen posture", "hissing possible"],
        "recommendation": "Cat smells something unpleasant or is angry/threatened. Check environment for irritants and give the cat space.",
        "severity": "warning",
    },
    {
        "behavior": "teeth_chattering",
        "group": "body_language_mouth",
        "description": "Cat chatters its teeth rapidly — typically triggered by seeing prey or an interesting visual stimulus.",
        "indicators": ["rapid jaw chattering", "focused gaze on object", "chirping sounds"],
        "recommendation": "Cat sees something interesting (bird, insect). This is a natural prey-drive response — normal behavior.",
        "severity": "normal",
    },
]


def get_body_language_records() -> list:
    """Return the embedded Cat-Emotional-Analysis body language knowledge records."""
    return BODY_LANGUAGE_RECORDS


def main():
    try:
        df = load_dataset_from_huggingface()
    except Exception as e:
        print(f"Error loading from HuggingFace: {e}")
        print("Make sure you are logged in: huggingface-cli login")
        sys.exit(1)

    records = process_dataset(df)

    if not records:
        print("No records processed. Check column mappings.")
        sys.exit(1)

    # Merge in Cat-Emotional-Analysis body language records
    body_language = get_body_language_records()
    existing_behaviors = {r["behavior"] for r in records}
    added = 0
    for bl_record in body_language:
        if bl_record["behavior"] not in existing_behaviors:
            records.append(bl_record)
            existing_behaviors.add(bl_record["behavior"])
            added += 1
    print(f"Added {added} body language records from Cat-Emotional-Analysis")

    print_summary(records)
    save_output(records)
    print("Done! The backend will load behavior_data.json on next start.")


if __name__ == "__main__":
    main()

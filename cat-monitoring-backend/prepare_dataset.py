"""
prepare_dataset.py
Extracts cat crops from COCO datasets and merges them into training_data/<class_name>/

Datasets processed:
  CAT-BEHAVIOR-4  : behavior class IDs 8–14  (primary dataset)
  CAT-BEHAVIOR-1  : behavior class IDs 1–7   (same 7 classes, offset by 7)
  CAT-BEHAVIER    : cat-behavier by nazif-kerem-atar (adds cat_drinking images)
                    Download with: python download_datasets.py --api_key YOUR_KEY

Usage:
  python prepare_dataset.py
"""

import json
import os
import shutil
import cv2

BASE_DIR    = os.path.dirname(__file__)
OUTPUT_DIR  = os.path.join(BASE_DIR, "training_data")
SPLITS      = ["train", "valid", "test"]
CROP_PAD    = 20   # pixels of context around each bounding box

# Each dataset entry: (directory, {category_id: class_name}, prefix_for_filenames)
# CAT-BEHAVIOR-4: IDs 8–14
V4_CLASSES = {
    8:  "cat_drinking",
    9:  "cat_eating",
    10: "cat_fighting",
    11: "cat_laying",
    12: "cat_playing",
    13: "cat_sitting",
    14: "cat_stratching",
}

# CAT-BEHAVIOR-1: IDs 1–7, same order as V4 (offset -7)
V1_CLASSES = {i: name for i, name in zip(range(1, 8), V4_CLASSES.values())}

# Name map for v2/v3/any future version — matches by category name so IDs don't matter
VNAME_MAP = {cls: cls for cls in V4_CLASSES.values()}

DATASETS = [
    {
        "dir":     os.path.join(BASE_DIR, "CAT-BEHAVIOR-4"),
        "classes": V4_CLASSES,
        "prefix":  "v4",
    },
    {
        "dir":     os.path.join(BASE_DIR, "CAT-BEHAVIOR-1"),
        "classes": V1_CLASSES,
        "prefix":  "v1",
    },
    # Extra versions from cat_behavior_classification — auto-included if downloaded
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-2"),
        "name_map": VNAME_MAP,
        "prefix":   "v2",
    },
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-3"),
        "name_map": VNAME_MAP,
        "prefix":   "v3",
    },
    # master-project-yuphy/cat-behavior (separate project, same workspace = same style)
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-ALT-1"),
        "name_map": VNAME_MAP,
        "prefix":   "alt1",
    },
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-ALT-2"),
        "name_map": VNAME_MAP,
        "prefix":   "alt2",
    },
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-ALT-3"),
        "name_map": VNAME_MAP,
        "prefix":   "alt3",
    },
    {
        "dir":      os.path.join(BASE_DIR, "CAT-BEHAVIOR-ALT-4"),
        "name_map": VNAME_MAP,
        "prefix":   "alt4",
    },
    # CAT-BEHAVIER (nazif-kerem-atar) was tested but caused distribution shift:
    # their images have different visual style/lighting from CAT-BEHAVIOR-1/4,
    # which degraded all other classes even when only cat_drinking was mapped.
    # Removed — original datasets give better overall accuracy (91%).
]


def extract_crops(dataset_dir: str, split: str, prefix: str,
                  classes: dict = None, name_map: dict = None) -> int:
    """
    Extract bounding-box crops for one dataset split.
    Supports two modes:
      classes  : {category_id: class_name}  — used for datasets with fixed IDs (v1/v4)
      name_map : {category_name: class_name} — used for datasets where IDs vary by export (cb)
    Returns the number of images saved.
    """
    ann_path = os.path.join(dataset_dir, split, "_annotations.coco.json")
    img_dir  = os.path.join(dataset_dir, split)

    if not os.path.exists(ann_path):
        return 0

    with open(ann_path) as f:
        data = json.load(f)

    # Build classes dict dynamically from COCO category names when name_map is given
    if name_map is not None:
        classes = {}
        for cat in data.get("categories", []):
            mapped = name_map.get(cat["name"])
            if mapped:
                classes[cat["id"]] = mapped

    id_to_file = {img["id"]: img["file_name"] for img in data["images"]}
    saved = 0

    for ann in data["annotations"]:
        cat_id = ann["category_id"]
        if cat_id not in classes:
            continue

        class_name = classes[cat_id]
        x, y, w, h = [int(v) for v in ann["bbox"]]
        img_file   = id_to_file[ann["image_id"]]
        img_path   = os.path.join(img_dir, img_file)

        if not os.path.exists(img_path):
            continue

        frame = cv2.imread(img_path)
        if frame is None:
            continue

        fh, fw = frame.shape[:2]
        x1 = max(0, x - CROP_PAD)
        y1 = max(0, y - CROP_PAD)
        x2 = min(fw, x + w + CROP_PAD)
        y2 = min(fh, y + h + CROP_PAD)
        crop = frame[y1:y2, x1:x2]

        if crop.size == 0 or crop.shape[0] < 32 or crop.shape[1] < 32:
            continue

        out_dir = os.path.join(OUTPUT_DIR, class_name)
        os.makedirs(out_dir, exist_ok=True)

        base     = os.path.splitext(img_file)[0]
        out_path = os.path.join(out_dir, f"{prefix}_{split}_{base}_ann{ann['id']}.jpg")
        cv2.imwrite(out_path, crop)
        saved += 1

    return saved


def main():
    # Clear and recreate output dir
    if os.path.exists(OUTPUT_DIR):
        shutil.rmtree(OUTPUT_DIR)
    os.makedirs(OUTPUT_DIR)

    grand_total = 0

    for ds in DATASETS:
        ds_name = os.path.basename(ds["dir"])
        if not os.path.isdir(ds["dir"]):
            print(f"  [SKIP] {ds_name} not found — skipping")
            continue

        print(f"\nExtracting crops from {ds_name} …")
        ds_total = 0
        for split in SPLITS:
            n = extract_crops(
                ds["dir"], split, ds["prefix"],
                classes=ds.get("classes"),
                name_map=ds.get("name_map"),
            )
            print(f"  {split:<6} {n} crops saved")
            ds_total += n
        print(f"  Subtotal: {ds_total}")
        grand_total += ds_total

    print(f"\n{'='*40}")
    print(f"Grand total: {grand_total} crops across both datasets")
    print(f"{'='*40}")

    print("\nPer-class breakdown:")
    class_totals = {}
    for cls in sorted(os.listdir(OUTPUT_DIR)):
        count = len(os.listdir(os.path.join(OUTPUT_DIR, cls)))
        class_totals[cls] = count
        bar = "█" * (count // 3)
        print(f"  {cls:<22} {count:>4}  {bar}")

    # Warn if any class still has very few samples
    print()
    for cls, count in class_totals.items():
        if count < 30:
            print(f"  ⚠  {cls} has only {count} images — consider collecting more data")

    print(f"\nReady → run: python train_model.py")
    print(f"         or: python train_model.py --backbone efficientnet --no-finetune")


if __name__ == "__main__":
    main()

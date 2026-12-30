"""
download_datasets.py
Downloads additional cat-behavior datasets from Roboflow to improve model accuracy.

Downloads from two projects in the same workspace:
  1. master-project-yuphy/cat_behavior_classification  (v1 and v4 already downloaded)
  2. master-project-yuphy/cat-behavior                 (separate project, more images)

Usage:
  python download_datasets.py --api_key YOUR_KEY

Your API key: roboflow.com → top-right profile icon → Settings → API
"""

import argparse
import os
import sys


# All known projects from the same workspace (same visual style = no distribution shift)
PROJECTS = [
    {
        "workspace": "master-project-yuphy",
        "project":   "cat_behavior_classification",
        "dest_prefix": "CAT-BEHAVIOR",          # saves as CAT-BEHAVIOR-<version>
        "name_map": None,                        # use numeric category IDs
    },
    {
        "workspace": "master-project-yuphy",
        "project":   "cat-behavior",
        "dest_prefix": "CAT-BEHAVIOR-ALT",      # saves as CAT-BEHAVIOR-ALT-<version>
        "name_map": None,
    },
]

# Classes we care about — used to verify compatibility
TARGET_CLASSES = {
    "cat_drinking", "cat_eating", "cat_fighting",
    "cat_laying", "cat_playing", "cat_sitting", "cat_stratching",
}


def install_roboflow():
    print("Installing roboflow package...")
    os.system(f'"{sys.executable}" -m pip install roboflow')


def download_version(project, version_num: int, dest: str) -> bool:
    if os.path.isdir(dest) and os.listdir(dest):
        print(f"  [SKIP] Already exists: {os.path.basename(dest)}")
        return False
    try:
        version = project.version(version_num)
        version.download("coco", location=dest)
        print(f"  Saved → {dest}")
        return True
    except Exception as e:
        print(f"  [WARN] Failed: {e}")
        return False


def process_project(rf, proj_cfg: dict, base_dir: str) -> list:
    workspace_name = proj_cfg["workspace"]
    project_name   = proj_cfg["project"]
    dest_prefix    = proj_cfg["dest_prefix"]

    print(f"\n{'─'*55}")
    print(f"Project: {workspace_name}/{project_name}")

    try:
        project = rf.workspace(workspace_name).project(project_name)
    except Exception as e:
        print(f"  [ERROR] Cannot access: {e}")
        return []

    # List all versions
    try:
        versions = [v.version for v in project.versions()]
        print(f"  Available versions: {versions}")
    except Exception:
        versions = [1, 2, 3, 4, 5]
        print(f"  Could not list versions — will try: {versions}")

    downloaded = []
    for v in versions:
        dest = os.path.join(base_dir, f"{dest_prefix}-{v}")
        print(f"\n  Downloading version {v}...")
        if download_version(project, v, dest):
            downloaded.append(v)

    return downloaded


def main():
    parser = argparse.ArgumentParser(description="Download Roboflow cat-behavior datasets")
    parser.add_argument("--api_key", required=True,
                        help="Roboflow API key — roboflow.com → Settings → API")
    args = parser.parse_args()

    try:
        from roboflow import Roboflow
    except ImportError:
        install_roboflow()
        from roboflow import Roboflow

    BASE_DIR = os.path.dirname(os.path.abspath(__file__))

    print(f"Connecting to Roboflow...")
    rf = Roboflow(api_key=args.api_key)

    all_downloaded = {}
    for proj in PROJECTS:
        new_versions = process_project(rf, proj, BASE_DIR)
        if new_versions:
            all_downloaded[proj["project"]] = new_versions

    print(f"\n{'='*55}")
    if all_downloaded:
        print("Downloaded:")
        for proj, versions in all_downloaded.items():
            print(f"  {proj}: versions {versions}")
        print("\nNext steps:")
        print("  1. python prepare_dataset.py   # re-extract all crops")
        print("  2. python train_model.py        # retrain with more data")
        print("  3. python evaluate.py           # check per-class accuracy")
    else:
        print("Nothing new downloaded — all versions already exist.")
    print(f"{'='*55}")


if __name__ == "__main__":
    main()

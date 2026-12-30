"""
evaluate.py
Evaluates the trained TFLite model against the validation set and generates:
  - Confusion matrix (saved as confusion_matrix.png)
  - Per-class precision, recall, F1-score
  - Overall accuracy

Inspired by the catMonitor project (github.com/tylerlv3/catMonitor).

Usage:
  python evaluate.py
  python evaluate.py --data_dir ./training_data --model ./cat_activity_model.tflite
"""

import argparse
import os
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"

import numpy as np
import cv2
from sklearn.metrics import (
    classification_report,
    confusion_matrix,
    ConfusionMatrixDisplay,
)
import matplotlib
matplotlib.use("Agg")   # headless — no display needed
import matplotlib.pyplot as plt

CLASSES = [
    "cat_drinking", "cat_eating", "cat_fighting",
    "cat_laying", "cat_playing", "cat_sitting", "cat_stratching",
]
IMG_SIZE = (224, 224)


# ── Model loading ─────────────────────────────────────────────────────────────

def load_tflite(model_path: str):
    try:
        import tflite_runtime.interpreter as tflite
        interp = tflite.Interpreter(model_path=model_path)
    except ImportError:
        import tensorflow as tf
        interp = tf.lite.Interpreter(model_path=model_path)
    interp.allocate_tensors()
    return interp


# ── Inference ─────────────────────────────────────────────────────────────────

def predict_batch(interp, image_paths: list) -> np.ndarray:
    """Run inference on a list of image paths. Returns predicted class indices."""
    inp_details = interp.get_input_details()
    out_details = interp.get_output_details()
    preds = []

    for path in image_paths:
        frame = cv2.imread(path)
        if frame is None:
            preds.append(-1)
            continue
        rgb     = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        # Model includes preprocessing internally — pass raw [0-255] pixels
        resized = cv2.resize(rgb, IMG_SIZE).astype(np.float32)
        interp.set_tensor(inp_details[0]["index"], np.expand_dims(resized, 0))
        interp.invoke()
        probs = interp.get_tensor(out_details[0]["index"])[0]
        preds.append(int(np.argmax(probs)))

    return np.array(preds)


# ── Data loading ──────────────────────────────────────────────────────────────

def load_validation_data(data_dir: str, val_fraction: float = 0.2):
    """
    Reconstruct the same train/val split used during training
    by taking the last `val_fraction` of files per class (sorted).
    """
    image_paths, true_labels = [], []

    for cls_idx, cls_name in enumerate(CLASSES):
        cls_dir = os.path.join(data_dir, cls_name)
        if not os.path.isdir(cls_dir):
            print(f"  [WARN] class folder not found: {cls_dir}")
            continue

        files = sorted([
            os.path.join(cls_dir, f)
            for f in os.listdir(cls_dir)
            if f.lower().endswith((".jpg", ".jpeg", ".png"))
        ])

        # Replicate the ImageDataGenerator validation_split (last 20% sorted)
        split_idx = max(1, int(len(files) * (1 - val_fraction)))
        val_files = files[split_idx:]

        image_paths.extend(val_files)
        true_labels.extend([cls_idx] * len(val_files))
        print(f"  {cls_name:<22} {len(val_files):>4} val images")

    return image_paths, np.array(true_labels)


# ── Confusion matrix ──────────────────────────────────────────────────────────

def save_confusion_matrix(y_true: np.ndarray, y_pred: np.ndarray, save_path: str):
    cm = confusion_matrix(y_true, y_pred, labels=list(range(len(CLASSES))))
    disp = ConfusionMatrixDisplay(confusion_matrix=cm, display_labels=CLASSES)

    fig, ax = plt.subplots(figsize=(10, 8))
    disp.plot(ax=ax, colorbar=True, cmap="Blues", xticks_rotation=45)
    ax.set_title("Cat Activity Model — Confusion Matrix", fontsize=14, pad=15)
    plt.tight_layout()
    fig.savefig(save_path, dpi=150)
    plt.close(fig)
    print(f"Confusion matrix saved → {save_path}")


# ── Per-class bar chart ───────────────────────────────────────────────────────

def save_per_class_accuracy(y_true: np.ndarray, y_pred: np.ndarray, save_path: str):
    per_class_acc = []
    for i in range(len(CLASSES)):
        mask = y_true == i
        if mask.sum() == 0:
            per_class_acc.append(0.0)
        else:
            per_class_acc.append((y_pred[mask] == i).mean())

    fig, ax = plt.subplots(figsize=(10, 5))
    colors = ["#e74c3c" if a < 0.5 else "#f39c12" if a < 0.75 else "#2ecc71"
              for a in per_class_acc]
    bars = ax.bar(CLASSES, [a * 100 for a in per_class_acc], color=colors)
    ax.set_ylim(0, 100)
    ax.set_ylabel("Accuracy (%)")
    ax.set_title("Per-Class Accuracy")
    ax.axhline(y=50, color="grey", linestyle="--", linewidth=0.8, label="50% baseline")
    for bar, acc in zip(bars, per_class_acc):
        ax.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 1,
                f"{acc:.0%}", ha="center", va="bottom", fontsize=9)
    plt.xticks(rotation=30, ha="right")
    plt.tight_layout()
    fig.savefig(save_path, dpi=150)
    plt.close(fig)
    print(f"Per-class accuracy chart saved → {save_path}")


# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Evaluate cat activity TFLite model")
    parser.add_argument("--data_dir", default="./training_data")
    parser.add_argument("--model",    default="./cat_activity_model.tflite")
    parser.add_argument("--val_split", type=float, default=0.2,
                        help="Fraction of data used as validation (must match training)")
    args = parser.parse_args()

    if not os.path.exists(args.model):
        print(f"[ERROR] Model not found: {args.model}")
        print("Run:  python train_model.py  first.")
        return

    if not os.path.isdir(args.data_dir):
        print(f"[ERROR] Data dir not found: {args.data_dir}")
        print("Run:  python prepare_dataset.py  first.")
        return

    print(f"\nLoading model: {args.model}")
    interp = load_tflite(args.model)

    print(f"\nLoading validation data from: {args.data_dir}")
    image_paths, y_true = load_validation_data(args.data_dir, args.val_split)
    print(f"Total validation samples: {len(image_paths)}\n")

    if len(image_paths) == 0:
        print("[ERROR] No validation images found.")
        return

    print("Running inference …")
    y_pred = predict_batch(interp, image_paths)

    # Remove failed reads
    valid_mask = y_pred >= 0
    y_true = y_true[valid_mask]
    y_pred = y_pred[valid_mask]

    overall_acc = (y_true == y_pred).mean()
    print(f"\n{'='*50}")
    print(f"Overall Accuracy: {overall_acc:.1%}")
    print(f"{'='*50}\n")

    print("Per-class Report:")
    print(classification_report(
        y_true, y_pred,
        labels=list(range(len(CLASSES))),
        target_names=CLASSES,
        zero_division=0,
    ))

    out_dir = os.path.dirname(os.path.abspath(args.model))
    save_confusion_matrix(y_true, y_pred,
                          os.path.join(out_dir, "confusion_matrix.png"))
    save_per_class_accuracy(y_true, y_pred,
                            os.path.join(out_dir, "per_class_accuracy.png"))

    # Identify worst-performing classes
    print("\nClasses needing more data / attention:")
    for i, cls in enumerate(CLASSES):
        mask = y_true == i
        if mask.sum() == 0:
            continue
        acc = (y_pred[mask] == i).mean()
        if acc < 0.6:
            wrong = [(CLASSES[j], int((y_pred[mask] == j).sum()))
                     for j in range(len(CLASSES)) if j != i and (y_pred[mask] == j).sum() > 0]
            wrong.sort(key=lambda x: -x[1])
            confusion_str = ", ".join(f"confused with {c} ({n}x)" for c, n in wrong[:2])
            print(f"  ✗ {cls:<22} {acc:.0%}  — {confusion_str}")

    print("\nDone. Open confusion_matrix.png and per_class_accuracy.png to review results.")


if __name__ == "__main__":
    main()

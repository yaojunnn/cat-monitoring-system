"""
Cat Activity CNN Trainer
Trains a Convolutional Neural Network on cat activity images and exports
a TensorFlow Lite model for use on mobile/edge devices.

Usage:
  pip install -r requirements.txt
  python train_model.py --data_dir ./training_data --epochs 30
  python train_model.py --data_dir ./training_data --epochs 30 --backbone efficientnet
  python train_model.py --data_dir ./training_data --epochs 30 --no-finetune

Directory structure expected:
  training_data/
    cat_drinking/   *.jpg
    cat_eating/     *.jpg
    cat_fighting/   *.jpg
    cat_laying/     *.jpg
    cat_playing/    *.jpg
    cat_sitting/    *.jpg
    cat_stratching/ *.jpg
"""

import argparse
import os
import numpy as np
import pandas as pd
import tensorflow as tf
from tensorflow.keras import layers, models
from tensorflow.keras.preprocessing.image import ImageDataGenerator
from sklearn.utils.class_weight import compute_class_weight


# ── Config ──────────────────────────────────────────────────────────────────

CLASSES = ["cat_drinking", "cat_eating", "cat_fighting", "cat_laying", "cat_playing", "cat_sitting", "cat_stratching"]
IMG_SIZE = (224, 224)
BATCH_SIZE = 16   # smaller batch is better for datasets with ~350 images
MODEL_SAVE_PATH      = os.path.join(os.path.dirname(__file__), "cat_activity_model.keras")
TFLITE_SAVE_PATH     = os.path.join(os.path.dirname(__file__), "cat_activity_model.tflite")
HISTORY_CSV          = os.path.join(os.path.dirname(__file__), "training_history.csv")


# ── Build model ───────────────────────────────────────────────────────────────

def build_model(num_classes: int, backbone: str = "mobilenet") -> tf.keras.Model:
    """
    Transfer learning classifier. Supports two backbones:
      - "mobilenet"   : MobileNetV2  – lighter, faster
      - "efficientnet": EfficientNetB0 – higher accuracy, still small

    Both backbones are frozen during Phase 1 (head training only).
    The model embeds the backbone's own preprocessing layer so inference
    code must pass raw uint8 pixels in [0, 255] — no manual normalisation.
    """
    inputs = layers.Input(shape=(*IMG_SIZE, 3))

    if backbone == "efficientnet":
        x = tf.keras.applications.efficientnet.preprocess_input(inputs)
        base = tf.keras.applications.EfficientNetB0(
            input_shape=(*IMG_SIZE, 3),
            include_top=False,
            weights="imagenet",
        )
    else:  # default: mobilenet
        x = tf.keras.applications.mobilenet_v2.preprocess_input(inputs)
        base = tf.keras.applications.MobileNetV2(
            input_shape=(*IMG_SIZE, 3),
            include_top=False,
            weights="imagenet",
        )

    base.trainable = False  # freeze during Phase 1
    x = base(x, training=False)
    x = layers.GlobalAveragePooling2D()(x)
    x = layers.Dropout(0.4)(x)
    x = layers.Dense(256, activation="relu")(x)
    x = layers.BatchNormalization()(x)
    x = layers.Dropout(0.3)(x)
    outputs = layers.Dense(num_classes, activation="softmax")(x)

    model = tf.keras.Model(inputs, outputs)
    model.compile(
        optimizer=tf.keras.optimizers.Adam(1e-3),
        loss=tf.keras.losses.CategoricalCrossentropy(label_smoothing=0.1),
        metrics=["accuracy"],
    )
    return model


def unfreeze_and_finetune(model: tf.keras.Model):
    """
    Unfreeze the top layers of the backbone and recompile with a low LR
    for fine-tuning after the head has converged.
    """
    base = next(l for l in model.layers if isinstance(l, tf.keras.Model))
    base.trainable = True
    # Keep all but the last 40 layers frozen
    for layer in base.layers[:-40]:
        layer.trainable = False

    model.compile(
        optimizer=tf.keras.optimizers.Adam(1e-5),
        loss=tf.keras.losses.CategoricalCrossentropy(label_smoothing=0.1),
        metrics=["accuracy"],
    )
    return model


# ── Data pipeline ────────────────────────────────────────────────────────────

def create_data_generators(data_dir: str):
    """
    Build train/validation ImageDataGenerators.

    IMPORTANT: validation uses a SEPARATE generator with NO augmentation.
    Using the same augmented generator for both splits inflates val variance
    and makes early stopping unreliable.
    """
    train_gen = ImageDataGenerator(
        rotation_range=20,
        width_shift_range=0.15,
        height_shift_range=0.15,
        horizontal_flip=True,
        vertical_flip=False,
        zoom_range=0.2,
        shear_range=0.1,
        brightness_range=[0.7, 1.3],
        channel_shift_range=20.0,
        fill_mode="nearest",
        validation_split=0.2,
    )

    # No augmentation for validation — only the same split fraction
    val_gen = ImageDataGenerator(validation_split=0.2)

    train_data = train_gen.flow_from_directory(
        data_dir,
        target_size=IMG_SIZE,
        batch_size=BATCH_SIZE,
        class_mode="categorical",
        subset="training",
        classes=CLASSES,
        shuffle=True,
        seed=42,
    )

    val_data = val_gen.flow_from_directory(
        data_dir,
        target_size=IMG_SIZE,
        batch_size=BATCH_SIZE,
        class_mode="categorical",
        subset="validation",
        classes=CLASSES,
        shuffle=False,
        seed=42,
    )

    return train_data, val_data


def get_class_weights(train_data) -> dict:
    """
    Compute class weights with targeted boosts for visually ambiguous classes.

    Observed per-class accuracy issues and their causes:
      cat_fighting  ~78%: visually similar to cat_playing (both show cats
                          interacting/moving together) → 2.5x boost
      cat_drinking  ~73%: visually similar to cat_eating (both show cat at a
                          bowl) → 1.8x boost
      cat_playing   ~86%: few images (102), confusable with cat_fighting
                          → 1.3x boost
      cat_sitting   ~86%: confusable with cat_laying (both are resting poses)
                          → 1.3x boost

    Boosts are applied on top of the balanced class weights so that classes
    with fewer images are already upweighted before the boost is applied.
    """
    labels = train_data.classes
    unique = np.unique(labels)
    weights = compute_class_weight("balanced", classes=unique, y=labels)
    weight_dict = dict(zip(unique, weights))

    BOOSTS = {
        "cat_fighting":  2.5,   # fighting/playing visual ambiguity
        "cat_drinking":  1.8,   # drinking/eating bowl confusion
        "cat_playing":   1.3,   # few images + fighting confusion
        "cat_sitting":   1.3,   # sitting/laying resting-pose confusion
    }

    indices = train_data.class_indices   # {class_name: idx}
    for cls, boost in BOOSTS.items():
        if cls in indices:
            idx = indices[cls]
            weight_dict[idx] *= boost
            print(f"  [class_weights] {cls} boost x{boost} → {weight_dict[idx]:.3f}")

    return weight_dict


# ── TFLite conversion ────────────────────────────────────────────────────────

def convert_to_tflite(model: tf.keras.Model, save_path: str):
    """
    Convert the trained Keras model to TFLite format with full-integer
    quantisation to minimise size and latency on mobile devices.
    """
    import logging, os as _os
    # Suppress verbose TFLite conversion logs
    tf.get_logger().setLevel(logging.ERROR)
    _os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    tflite_model = converter.convert()

    with open(save_path, "wb") as f:
        f.write(tflite_model)

    tf.get_logger().setLevel(logging.WARNING)  # restore
    size_kb = os.path.getsize(save_path) / 1024
    print(f"TFLite model saved → {save_path}  ({size_kb:.1f} KB)")


# ── Training history analysis (Pandas) ──────────────────────────────────────

def save_and_summarise_history(history, save_path: str):
    """
    Use Pandas to store training metrics per epoch and print a summary,
    matching the project's use of Pandas for behavioural data analysis.
    """
    df = pd.DataFrame(history.history)
    df.index.name = "epoch"
    df.to_csv(save_path)

    best_epoch = df["val_accuracy"].idxmax()
    print("\n=== Training Summary ===")
    print(df[["accuracy", "val_accuracy", "loss", "val_loss"]].to_string())
    print(f"\nBest epoch: {best_epoch}  "
          f"val_acc={df.loc[best_epoch, 'val_accuracy']:.4f}  "
          f"val_loss={df.loc[best_epoch, 'val_loss']:.4f}")
    print(f"History saved → {save_path}")
    print("========================\n")


# ── Main ─────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Train cat activity CNN")
    parser.add_argument("--data_dir", default="./training_data",
                        help="Root directory of labelled image folders")
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--backbone", choices=["mobilenet", "efficientnet"],
                        default="mobilenet",
                        help="Backbone: 'mobilenet' (MobileNetV2, default) or "
                             "'efficientnet' (EfficientNetB0, higher accuracy)")
    parser.add_argument("--no-finetune", action="store_true",
                        help="Skip Phase 2 fine-tuning (recommended for very small datasets)")
    args = parser.parse_args()

    if not os.path.isdir(args.data_dir):
        print(f"Data directory not found: {args.data_dir}")
        print("Run:  python prepare_dataset.py  first to build the training_data/ folder.")
        return

    print(f"TensorFlow version: {tf.__version__}")
    print(f"NumPy version: {np.__version__}")
    print(f"Backbone: {args.backbone}  |  Fine-tuning: {not args.no_finetune}")

    train_data, val_data = create_data_generators(args.data_dir)
    class_weights = get_class_weights(train_data)
    print(f"\nClass weights (to balance imbalanced classes): {class_weights}\n")

    model = build_model(num_classes=len(CLASSES), backbone=args.backbone)
    model.summary()

    # ── Phase 1: train only the head (backbone frozen) ──────────────────────
    print("\n=== Phase 1: Training classification head (backbone frozen) ===")
    callbacks_phase1 = [
        tf.keras.callbacks.EarlyStopping(
            monitor="val_accuracy", patience=10, restore_best_weights=True, verbose=1
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_accuracy", factor=0.5, patience=4, verbose=1
        ),
        tf.keras.callbacks.ModelCheckpoint(
            MODEL_SAVE_PATH, monitor="val_accuracy",
            save_best_only=True, verbose=1
        ),
    ]

    history1 = model.fit(
        train_data,
        validation_data=val_data,
        epochs=args.epochs,
        callbacks=callbacks_phase1,
        class_weight=class_weights,
    )

    if args.no_finetune:
        # Best weights already restored by EarlyStopping; model already saved by checkpoint
        print("\nSkipping Phase 2 (--no-finetune flag set).")
        save_and_summarise_history(history1, HISTORY_CSV)
        # Reload best checkpoint for TFLite conversion
        best_model = tf.keras.models.load_model(MODEL_SAVE_PATH)
        convert_to_tflite(best_model, TFLITE_SAVE_PATH)
    else:
        # ── Phase 2: fine-tune top layers of backbone ─────────────────────────
        print("\n=== Phase 2: Fine-tuning top backbone layers ===")
        model = unfreeze_and_finetune(model)

        callbacks_phase2 = [
            tf.keras.callbacks.EarlyStopping(
                monitor="val_accuracy", patience=10, restore_best_weights=True, verbose=1
            ),
            tf.keras.callbacks.ReduceLROnPlateau(
                monitor="val_accuracy", factor=0.5, patience=4, verbose=1
            ),
            tf.keras.callbacks.ModelCheckpoint(
                MODEL_SAVE_PATH, monitor="val_accuracy",
                save_best_only=True, verbose=1
            ),
        ]

        history2 = model.fit(
            train_data,
            validation_data=val_data,
            epochs=args.epochs // 2,
            callbacks=callbacks_phase2,
            class_weight=class_weights,
        )

        # Merge histories for summary
        combined = {}
        for key in history1.history:
            combined[key] = history1.history[key] + history2.history.get(key, [])
        history1.history = combined

        save_and_summarise_history(history1, HISTORY_CSV)
        # Best model already saved by checkpoint; reload it for TFLite conversion
        best_model = tf.keras.models.load_model(MODEL_SAVE_PATH)
        convert_to_tflite(best_model, TFLITE_SAVE_PATH)

    print("\nDone!")
    print(f"  Latest model saved → cat_activity_model.tflite")
    print(f"\n  Run evaluate.py to check accuracy, then manually save the best:")
    print(f"    python evaluate.py")
    print(f"    copy cat_activity_model.tflite cat_activity_model_best.tflite")


if __name__ == "__main__":
    main()

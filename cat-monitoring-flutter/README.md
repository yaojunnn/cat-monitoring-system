# CatMon — Flutter App

Real-time cat monitoring app for Android, iOS, and Windows with AI behavior analysis, multi-cat tracking, live camera streams, alert management, and vet report sharing.

## Quick Start

```bash
flutter pub get
flutter run
```

## Platform Setup

| Platform | `kApiBase` in `lib/main.dart` |
|---|---|
| Android Emulator | `http://10.0.2.2:5000` |
| iOS Simulator | `http://localhost:5000` |
| Physical Device / Windows | `http://<your-machine-ip>:5000` |

## Build

```bash
# Android APK
flutter build apk --release

# Windows desktop
flutter build windows --release

# Regenerate app icons after changing assets/icon/app_icon.png
flutter pub run flutter_launcher_icons
```

## Features

- User authentication — register, login, JWT with remember-me
- Live WebSocket feed with auto-reconnect
- Multi-cat selector with per-cat alert indicator
- Activity line chart and bar chart (fl_chart)
- AI behavior analysis card with confidence score
- Alert management — view, resolve, and watch 15-second video clips
- Cat CRUD — add, edit, delete with reference photo upload
- Camera management — add/edit/delete IP/CCTV cameras by RTSP URL
- Track-to-cat mapping — assign centroid tracker IDs to registered cats
- MJPEG live stream viewer
- Activity reports — daily, weekly, monthly with PDF export and Send to Vet
- Settings — edit username, email, password, SMTP email notifications
- Onboarding flow for first-time setup
- Desktop notifications (Windows) via local_notifier

## Navigation

| Tab | Description |
|---|---|
| Monitor | Live charts, behavior panel, activity feed |
| Live | MJPEG live stream per camera |
| Cats | Cat CRUD with reference photos |
| Alerts | Active and resolved alerts with video clips |
| Cameras | Camera management and track→cat mappings |
| Reports | Historical activity reports, PDF export, Send to Vet |
| Settings | User profile and email notification config |

## AI Behavior Classes

| Model Class | Displayed As |
|---|---|
| `cat_drinking` | Drinking |
| `cat_eating` | Eating |
| `cat_fighting` | Fighting |
| `cat_laying` | Sleeping / Laying |
| `cat_playing` | Playing |
| `cat_sitting` | Sitting |
| `cat_stratching` | Scratching |

## Automatic Alerts

| Alert Type | Condition | Severity | Video Clip |
|---|---|---|---|
| `sleeping_too_long` | Sleeping > 2 hours continuously | Low | No |
| `no_eating` | No eating detected > 12 hours | High | Yes |
| `abnormal_behavior` | Scratching > 5 minutes continuously | Medium | Yes |
| `disappeared` | Cat not detected > 30 minutes | High | Yes |

Medium and high severity alerts record a 15-second video clip and email the vet automatically (if vet email is set on the cat profile).

## Send to Vet

- **Automatic** — triggered on serious alerts; sends an email immediately, then re-sends with the video clip attached after 20 seconds
- **Manual** — from the Reports tab, generates a PDF activity report and emails it to the cat's vet email

## Key Dependencies

| Package | Purpose |
|---|---|
| `http` | REST API calls |
| `web_socket_channel` | WebSocket live updates |
| `fl_chart` | Activity and behavior charts |
| `shared_preferences` | JWT token persistence |
| `local_notifier` | Desktop alert notifications |
| `pdf` / `printing` | PDF report generation and export |
| `flutter_launcher_icons` | App icon generation |
| `firebase_messaging` | Push notifications (Android) |

## Environment

Backend must be running on port `5000` and the Python camera manager on port `5002`. Update `kApiBase` in `lib/main.dart` to match your network setup.

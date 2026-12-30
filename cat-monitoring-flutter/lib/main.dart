import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';
import 'package:fl_chart/fl_chart.dart';
import 'package:intl/intl.dart';
import 'package:file_picker/file_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:local_notifier/local_notifier.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'dart:math' show pi, cos, sin, tan, min;
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

// ============================================================
// CONFIG
// ============================================================

class ServerConfig {
  static String _apiBase = const String.fromEnvironment(
    'API_BASE', defaultValue: 'http://10.0.2.2:5000');

  static String get apiBase => _apiBase;
  static String get wsBase => _apiBase
      .replaceFirst(RegExp(r'^https://'), 'wss://')
      .replaceFirst(RegExp(r'^http://'), 'ws://');

  static Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString('cm_server_url');
    if (saved != null && saved.isNotEmpty) _apiBase = saved;
  }

  static Future<void> save(String url) async {
    final cleaned = url.trim().replaceAll(RegExp(r'/+$'), '');
    if (cleaned.isEmpty) return;
    _apiBase = cleaned;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('cm_server_url', cleaned);
  }
}

String get kApiBase => ServerConfig.apiBase;
String get kWsUrl   => ServerConfig.wsBase;

// ============================================================
// CONSTANTS
// ============================================================

const kAlertTypeLabels = {
  'sleeping_too_long': 'Sleeping Too Long',
  'no_eating': 'Not Eating',
  'disappeared': 'Disappeared',
  'abnormal_behavior': 'Abnormal Behavior',
  'health_emergency': 'Health Emergency',
};

const kActivityColors = {
  // grouped keys
  'sleeping/sitting':    Color(0xFF6366F1),
  'eating/drinking':     Color(0xFF10B981),
  'grooming/scratching': Color(0xFFF59E0B),
  'playing/fighting':    Color(0xFFEF4444),
  'walking':             Color(0xFF3B82F6),
  'idle':                Color(0xFF6B7280),
  // individual keys — distinct colour per activity
  'sleeping':   Color(0xFF6366F1), // indigo
  'playing':    Color(0xFFEF4444), // red
  'grooming':   Color(0xFFF59E0B), // amber
  'eating':     Color(0xFF10B981), // emerald
  'fighting':   Color(0xFFF97316), // orange  (≠ red)
  'scratching': Color(0xFF8B5CF6), // violet  (≠ amber)
  'drinking':   Color(0xFF06B6D4), // cyan    (≠ green)
  'distressed': Color(0xFFDC2626), // dark red
};

// ============================================================
// NOTIFICATION SERVICE
// ============================================================

class NotificationService {
  static bool _initialized = false;
  static final _flutterNotif = FlutterLocalNotificationsPlugin();
  static int _notifId = 0;

  static Future<void> init() async {
    if (_initialized) return;
    if (Platform.isAndroid || Platform.isIOS) {
      const android = AndroidInitializationSettings('@mipmap/ic_launcher');
      const ios     = DarwinInitializationSettings();
      await _flutterNotif.initialize(
        const InitializationSettings(android: android, iOS: ios),
      );
      // Request Android 13+ notification permission
      await _flutterNotif
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
    } else {
      await localNotifier.setup(appName: 'CatMon');
    }
    _initialized = true;
  }

  static Future<void> showAlert({
    required String title,
    required String body,
    String severity = 'medium',
  }) async {
    if (!_initialized) return;
    if (Platform.isAndroid || Platform.isIOS) {
      const androidDetails = AndroidNotificationDetails(
        'cat_alerts', 'Cat Alerts',
        channelDescription: 'Alerts from your cat monitoring system',
        importance: Importance.high, priority: Priority.high,
      );
      await _flutterNotif.show(
        _notifId++, title, body,
        const NotificationDetails(android: androidDetails),
      );
    } else {
      final notification = LocalNotification(title: title, body: body);
      await notification.show();
    }
  }
}

// ============================================================
// MODELS
// ============================================================

class Cat {
  final String id;
  final String name;
  final String breed;
  final int? age;
  final String status;
  final DateTime? lastSeen;
  final String? referencePhoto;
  final String? referencePhotoType;
  final String? location;
  final String? microchipId;
  final Map<String, dynamic>? alertThresholds;
  final String role; // 'owner' or 'viewer'
  final String? vetEmail;

  const Cat({
    required this.id,
    required this.name,
    required this.breed,
    this.age,
    required this.status,
    this.lastSeen,
    this.referencePhoto,
    this.referencePhotoType,
    this.location,
    this.microchipId,
    this.alertThresholds,
    this.role = 'owner',
    this.vetEmail,
  });

  bool get isViewer => role == 'viewer';

  factory Cat.fromJson(Map<String, dynamic> j) => Cat(
        id: j['_id'] ?? '',
        name: j['name'] ?? 'Unknown',
        breed: j['breed'] ?? '',
        age: j['age'] != null ? (j['age'] as num).toInt() : null,
        status: j['status'] ?? 'active',
        lastSeen: j['lastSeen'] != null ? DateTime.tryParse(j['lastSeen']) : null,
        referencePhoto: j['referencePhoto'],
        referencePhotoType: j['referencePhotoType'],
        location: j['location'],
        microchipId: j['microchipId'],
        alertThresholds: j['alertThresholds'] != null
            ? Map<String, dynamic>.from(j['alertThresholds'] as Map)
            : null,
        role: j['_role']?.toString() ?? 'owner',
        vetEmail: j['vetEmail'],
      );
}

class MonitoringPoint {
  final DateTime timestamp;
  final String activity;
  final String zone;
  final String posture;
  final double? lat;
  final double? lng;
  final String alertLevel;
  final BehaviorAnalysis? behavior;

  const MonitoringPoint({
    required this.timestamp,
    required this.activity,
    required this.zone,
    required this.posture,
    this.lat,
    this.lng,
    required this.alertLevel,
    this.behavior,
  });

  factory MonitoringPoint.fromJson(Map<String, dynamic> j) {
    final loc = j['location'] as Map<String, dynamic>?;
    final beh = j['behaviorAnalysis'] as Map<String, dynamic>?;
    return MonitoringPoint(
      timestamp: DateTime.tryParse(j['timestamp'] ?? '') ?? DateTime.now(),
      activity: j['activity'] ?? 'unknown',
      zone: j['zone'] ?? 'Unknown',
      posture: j['posture'] ?? 'unknown',
      lat: (loc?['latitude'] as num?)?.toDouble(),
      lng: (loc?['longitude'] as num?)?.toDouble(),
      alertLevel: j['alertLevel'] ?? 'normal',
      behavior: beh != null ? BehaviorAnalysis.fromJson(beh) : null,
    );
  }
}

class BehaviorAnalysis {
  final String detectedBehavior;
  final double confidence;
  final String description;
  final List<String> indicators;
  final String recommendation;

  const BehaviorAnalysis({
    required this.detectedBehavior,
    required this.confidence,
    required this.description,
    required this.indicators,
    required this.recommendation,
  });

  factory BehaviorAnalysis.fromJson(Map<String, dynamic> j) => BehaviorAnalysis(
        detectedBehavior: j['detectedBehavior'] ?? '',
        confidence: (j['confidence'] as num?)?.toDouble() ?? 0,
        description: j['description'] ?? '',
        indicators: (j['indicators'] as List?)?.map((e) => e.toString()).toList() ?? [],
        recommendation: j['recommendation'] ?? '',
      );
}

class CatAlert {
  final String id;
  final String message;
  final String severity;
  final String type;
  final bool resolved;
  final DateTime createdAt;
  final String? catName;
  final String? clipPath;

  const CatAlert({
    required this.id,
    required this.message,
    required this.severity,
    required this.type,
    required this.resolved,
    required this.createdAt,
    this.catName,
    this.clipPath,
  });

  factory CatAlert.fromJson(Map<String, dynamic> j) {
    final catId = j['catId'];
    String? catName;
    if (catId is Map) catName = catId['name']?.toString();
    return CatAlert(
      id: j['_id'] ?? '',
      message: j['message'] ?? '',
      severity: j['severity'] ?? 'low',
      type: j['type'] ?? '',
      resolved: j['resolved'] == true,
      createdAt: DateTime.tryParse(j['createdAt'] ?? '') ?? DateTime.now(),
      catName: catName ?? j['catName']?.toString(),
      clipPath: j['clipPath']?.toString(),
    );
  }
}

class DailyBreakdown {
  final String date;
  final Map<String, int> activities;
  final double? avgHeartRate;
  final double? avgTemperature;

  const DailyBreakdown({
    required this.date,
    required this.activities,
    this.avgHeartRate,
    this.avgTemperature,
  });

  factory DailyBreakdown.fromJson(Map<String, dynamic> j) => DailyBreakdown(
        date: j['date'] ?? '',
        activities: Map<String, int>.from(
          (j['activities'] as Map<String, dynamic>? ?? {}).map(
            (k, v) => MapEntry(k, (v as num).toInt()),
          ),
        ),
        avgHeartRate: (j['avgHeartRate'] as num?)?.toDouble(),
        avgTemperature: (j['avgTemperature'] as num?)?.toDouble(),
      );
}

class ActivityReport {
  final int totalReadings;
  final String mostCommonActivity;
  final Map<String, int> activityFrequency;
  final int alertTotal;
  final int alertUnresolved;
  final Map<String, int> alertByType;
  final List<DailyBreakdown> dailyBreakdown;
  final List<CatAlert> recentAlerts;

  const ActivityReport({
    required this.totalReadings,
    required this.mostCommonActivity,
    required this.activityFrequency,
    required this.alertTotal,
    required this.alertUnresolved,
    required this.alertByType,
    required this.dailyBreakdown,
    required this.recentAlerts,
  });

  factory ActivityReport.fromJson(Map<String, dynamic> j) {
    final summary = j['alertSummary'] as Map<String, dynamic>? ?? {};
    return ActivityReport(
      totalReadings: (j['totalReadings'] as num?)?.toInt() ?? 0,
      mostCommonActivity: j['mostCommonActivity'] ?? '',
      activityFrequency: Map<String, int>.from(
        (j['activityFrequency'] as Map<String, dynamic>? ?? {}).map(
          (k, v) => MapEntry(k, (v as num).toInt()),
        ),
      ),
      alertTotal: (summary['total'] as num?)?.toInt() ?? 0,
      alertUnresolved: (summary['unresolved'] as num?)?.toInt() ?? 0,
      alertByType: Map<String, int>.from(
        (summary['byType'] as Map<String, dynamic>? ?? {}).map(
          (k, v) => MapEntry(k, (v as num).toInt()),
        ),
      ),
      dailyBreakdown: (j['dailyBreakdown'] as List? ?? [])
          .map((d) => DailyBreakdown.fromJson(d as Map<String, dynamic>))
          .toList(),
      recentAlerts: (j['recentAlerts'] as List? ?? [])
          .map((a) => CatAlert.fromJson(a as Map<String, dynamic>))
          .toList(),
    );
  }
}

class TrendItem {
  final int current;
  final int previous;
  final int change; // percentage, positive = increase
  const TrendItem({required this.current, required this.previous, required this.change});
  factory TrendItem.fromJson(Map<String, dynamic> j) => TrendItem(
        current:  (j['current']  as num?)?.toInt() ?? 0,
        previous: (j['previous'] as num?)?.toInt() ?? 0,
        change:   (j['change']   as num?)?.toInt() ?? 0,
      );
}

class ActivityTrends {
  final int periodDays;
  final Map<String, TrendItem> activityTrends;
  final TrendItem alertTrend;
  final TrendItem dataTrend;

  const ActivityTrends({
    required this.periodDays,
    required this.activityTrends,
    required this.alertTrend,
    required this.dataTrend,
  });

  factory ActivityTrends.fromJson(Map<String, dynamic> j) {
    final rawAct = j['activityTrends'] as Map<String, dynamic>? ?? {};
    return ActivityTrends(
      periodDays: (j['periodDays'] as num?)?.toInt() ?? 7,
      activityTrends: rawAct.map(
        (k, v) => MapEntry(k, TrendItem.fromJson(v as Map<String, dynamic>)),
      ),
      alertTrend: TrendItem.fromJson(
          (j['alertTrend'] as Map<String, dynamic>?) ?? {}),
      dataTrend: TrendItem.fromJson(
          (j['dataTrend'] as Map<String, dynamic>?) ?? {}),
    );
  }
}

// ============================================================
// CAMERA MODEL
// ============================================================

class CameraDevice {
  final String id;
  final String name;
  final String source;
  final List<Map<String, dynamic>> catMappings;
  final String role; // 'owner' or 'viewer'

  const CameraDevice({
    required this.id,
    required this.name,
    required this.source,
    required this.catMappings,
    this.role = 'owner',
  });

  bool get isViewer => role == 'viewer';

  factory CameraDevice.fromJson(Map<String, dynamic> j) => CameraDevice(
        id: j['_id'] ?? '',
        name: j['name'] ?? 'Unknown',
        source: j['source']?.toString() ?? '0',
        catMappings: (j['catMappings'] as List? ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList(),
        role: j['_role']?.toString() ?? 'owner',
      );
}

const Map<String, String> kActivityEmoji = {
  'eating':     '🍽️',
  'drinking':   '💧',
  'fighting':   '⚔️',
  'sleeping':   '😴',
  'playing':    '🎮',
  'idle':       '😐',
  'scratching': '🐾',
};

const Map<String, String> kActivityLabel = {
  'sleeping':   'Laying / Resting / Sleeping',
  'playing':    'Playing',
  'eating':     'Eating',
  'walking':    'Walking',
  'grooming':   'Grooming',
  'idle':       'Sitting / Idle',
  'drinking':   'Drinking',
  'fighting':   'Fighting',
  'scratching': 'Scratching',
};

String formatActivity(String? raw) {
  if (raw == null || raw.isEmpty) return 'Unknown';
  return kActivityLabel[raw] ?? raw[0].toUpperCase() + raw.substring(1);
}

// ============================================================
// AUTH SERVICE
// ============================================================

class AuthService {
  static const _tokenKey    = 'cm_token';
  static const _userKey     = 'cm_user';
  static const _rememberKey = 'cm_remember';

  static String? _token;
  static Map<String, dynamic>? _user;

  static String? get token => _token;
  static Map<String, dynamic>? get user => _user;
  static bool get isLoggedIn => _token != null;

  /// On startup: only restore session if "Remember me" was previously set.
  static Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    final remembered = prefs.getBool(_rememberKey) ?? false;
    if (!remembered) return; // no remember → start fresh (auto-logout)
    _token = prefs.getString(_tokenKey);
    final raw = prefs.getString(_userKey);
    if (raw != null) _user = jsonDecode(raw) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> login(
      String email, String password, {bool rememberMe = true}) async {
    final r = await http.post(
      Uri.parse('$kApiBase/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'identifier': email, 'password': password}),
    );
    final body = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) throw Exception(body['error'] ?? 'Login failed');
    await _save(body['token'] as String, body['user'] as Map<String, dynamic>,
        rememberMe: rememberMe);
    // Register FCM token so the backend can send push notifications
    _registerFcmToken(body['token'] as String);
    return body['user'] as Map<String, dynamic>;
  }

  static Future<void> _registerFcmToken(String jwtToken) async {
    try {
      if (!Platform.isAndroid && !Platform.isIOS) return;
      await Firebase.initializeApp();
      final fcmToken = await FirebaseMessaging.instance.getToken();
      if (fcmToken == null) return;
      await http.post(
        Uri.parse('$kApiBase/api/auth/fcm-token'),
        headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer $jwtToken'},
        body: jsonEncode({'token': fcmToken}),
      );
    } catch (_) {}
  }

  static Future<Map<String, dynamic>> register(
      String username, String email, String password, {bool rememberMe = true}) async {
    final r = await http.post(
      Uri.parse('$kApiBase/api/auth/register'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'username': username, 'email': email, 'password': password}),
    );
    final body = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) throw Exception(body['error'] ?? 'Registration failed');
    await _save(body['token'] as String, body['user'] as Map<String, dynamic>,
        rememberMe: rememberMe);
    return body['user'] as Map<String, dynamic>;
  }

  static Future<void> logout() async {
    // Tell the backend to stop the camera manager for this user
    try {
      await http.post(Uri.parse('$kApiBase/api/auth/logout'),
          headers: {'Content-Type': 'application/json', if (_token != null) 'Authorization': 'Bearer $_token'});
    } catch (_) {}
    _token = null;
    _user = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_userKey);
    await prefs.remove(_rememberKey);
  }

  /// Update in-memory + persisted session after a profile update.
  static Future<void> updateSession(String token, Map<String, dynamic> user) async {
    await _save(token, user, rememberMe: (await SharedPreferences.getInstance()).getBool(_rememberKey) ?? false);
  }

  static Future<void> _save(String token, Map<String, dynamic> user,
      {bool rememberMe = false}) async {
    _token = token;
    _user = user;
    final prefs = await SharedPreferences.getInstance();
    if (rememberMe) {
      await prefs.setBool(_rememberKey, true);
      await prefs.setString(_tokenKey, token);
      await prefs.setString(_userKey, jsonEncode(user));
    } else {
      // Session only — don't persist, clear any previous remember data
      await prefs.remove(_rememberKey);
      await prefs.remove(_tokenKey);
      await prefs.remove(_userKey);
    }
  }
}

// ============================================================
// API SERVICE
// ============================================================

class ApiService {
  static final _client = http.Client();

  static Map<String, String> get _headers => {
    'Content-Type': 'application/json',
    if (AuthService.token != null) 'Authorization': 'Bearer ${AuthService.token}',
  };

  static Future<List<Cat>> fetchCats() async {
    final r = await _client.get(Uri.parse('$kApiBase/api/cats'), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    final body = jsonDecode(r.body);
    final list = body is List ? body : <dynamic>[];
    return list.map((j) => Cat.fromJson(j)).toList();
  }

  static Future<Cat> createCat(Map<String, dynamic> data) async {
    final r = await _client.post(
      Uri.parse('$kApiBase/api/cats'),
      headers: _headers,
      body: jsonEncode(data),
    );
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return Cat.fromJson(jsonDecode(r.body));
  }

  static Future<Cat> updateCat(String id, Map<String, dynamic> data) async {
    final r = await _client.put(
      Uri.parse('$kApiBase/api/cats/$id'),
      headers: _headers,
      body: jsonEncode(data),
    );
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return Cat.fromJson(jsonDecode(r.body));
  }

  static Future<void> deleteCat(String id) async {
    await _client.delete(Uri.parse('$kApiBase/api/cats/$id'), headers: _headers);
  }

  static Future<List<MonitoringPoint>> fetchHistory(String catId, {int hours = 1}) async {
    final r = await _client.get(Uri.parse('$kApiBase/api/history/$catId?hours=$hours'), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    final body = jsonDecode(r.body);
    final list = body is List ? body : <dynamic>[];
    return list.map((j) => MonitoringPoint.fromJson(j)).toList();
  }

  static Future<void> clearHistory(String catId) async {
    await _client.delete(Uri.parse('$kApiBase/api/monitoring/$catId'), headers: _headers);
  }

  static Future<List<CatAlert>> fetchAlerts() async {
    final r = await _client.get(Uri.parse('$kApiBase/api/alerts'), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    final body = jsonDecode(r.body);
    final list = body is List ? body : <dynamic>[];
    return list.map((j) => CatAlert.fromJson(j)).toList();
  }

  // A short-lived link to an alert clip, which the phone's browser can open without a login
  static Future<Uri> getClipLink(String alertId) async {
    final r = await _client.post(Uri.parse('$kApiBase/api/alerts/$alertId/clip-link'), headers: _headers);
    if (r.statusCode != 200) throw Exception('Clip not available');
    return Uri.parse('$kApiBase${jsonDecode(r.body)['path']}');
  }

  static Future<void> resolveAlert(String alertId) async {
    await _client.post(Uri.parse('$kApiBase/api/alerts/$alertId/resolve'), headers: _headers);
  }

  static Future<ActivityReport> fetchReport(String catId, String period,
      {DateTime? startDate, DateTime? endDate}) async {
    var url = '$kApiBase/api/report/$catId?period=$period';
    if (startDate != null && endDate != null) {
      String fmt(DateTime d) => d.toIso8601String().split('T')[0];
      url += '&startDate=${fmt(startDate)}&endDate=${fmt(endDate)}';
    }
    final r = await _client.get(Uri.parse(url), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return ActivityReport.fromJson(jsonDecode(r.body));
  }

  static Future<ActivityTrends> fetchTrends(String catId, {int days = 7}) async {
    final r = await _client.get(
        Uri.parse('$kApiBase/api/trends/$catId?days=$days'), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return ActivityTrends.fromJson(jsonDecode(r.body));
  }

  static Future<void> sendPdfToVet({
    required String catId,
    required String pdfBase64,
    required String period,
    required String dateLabel,
  }) async {
    final r = await _client.post(
      Uri.parse('$kApiBase/api/cats/$catId/send-vet-report'),
      headers: {..._headers, 'Content-Type': 'application/json'},
      body: jsonEncode({'pdfBase64': pdfBase64, 'period': period, 'dateLabel': dateLabel}),
    );
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
  }

  static Future<Map<String, dynamic>> analyzeFrame({
    required String base64Image,
    String mediaType = 'image/jpeg',
    String? catId,
    bool autoIdentify = false,
  }) async {
    final body = <String, dynamic>{
      'frame': base64Image,
      'mediaType': mediaType,
      if (catId != null && !autoIdentify) 'catId': catId,
      if (autoIdentify) 'autoIdentify': true,
    };
    final r = await _client.post(
      Uri.parse('$kApiBase/api/analyze-frame'),
      headers: _headers,
      body: jsonEncode(body),
    );
    final data = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) throw Exception(data['error'] ?? 'Analysis failed');
    return data['analysis'] as Map<String, dynamic>;
  }

  static Future<void> saveMonitoring(Map<String, dynamic> payload) async {
    final r = await _client.post(
      Uri.parse('$kApiBase/api/monitoring'),
      headers: _headers,
      body: jsonEncode(payload),
    );
    if (r.statusCode >= 400) {
      throw Exception(jsonDecode(r.body)['error'] ?? 'Save failed');
    }
  }

  static Future<List<CameraDevice>> fetchCameras() async {
    final r = await _client.get(Uri.parse('$kApiBase/api/cameras'), headers: _headers);
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    final body = jsonDecode(r.body);
    final list = body is List ? body : <dynamic>[];
    return list.map((j) => CameraDevice.fromJson(j as Map<String, dynamic>)).toList();
  }

  static Future<CameraDevice> createCamera(Map<String, dynamic> data) async {
    final r = await _client.post(
      Uri.parse('$kApiBase/api/cameras'),
      headers: _headers,
      body: jsonEncode(data),
    );
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return CameraDevice.fromJson(jsonDecode(r.body) as Map<String, dynamic>);
  }

  static Future<CameraDevice> updateCamera(String id, Map<String, dynamic> data) async {
    final r = await _client.put(
      Uri.parse('$kApiBase/api/cameras/$id'),
      headers: _headers,
      body: jsonEncode(data),
    );
    if (r.statusCode >= 400) throw Exception(jsonDecode(r.body)['error'] ?? r.body);
    return CameraDevice.fromJson(jsonDecode(r.body) as Map<String, dynamic>);
  }

  static Future<void> deleteCamera(String id) async {
    await _client.delete(Uri.parse('$kApiBase/api/cameras/$id'), headers: _headers);
  }

  static Future<Map<String, dynamic>> updateProfile({
    required String username,
    required String email,
    String? currentPassword,
    String? newPassword,
  }) async {
    final body = <String, dynamic>{'username': username, 'email': email};
    if (newPassword != null && newPassword.isNotEmpty) {
      body['currentPassword'] = currentPassword ?? '';
      body['newPassword'] = newPassword;
    }
    final r = await _client.put(
      Uri.parse('$kApiBase/api/auth/profile'),
      headers: _headers,
      body: jsonEncode(body),
    );
    final data = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) throw Exception(data['error'] ?? 'Update failed');
    return data;
  }

  static Future<List<Map<String, dynamic>>> analyzeFrameMulti({
    required String base64Image,
    String mediaType = 'image/jpeg',
    String? cameraId,
  }) async {
    final body = <String, dynamic>{
      'image': base64Image,
      'mediaType': mediaType,
      if (cameraId != null) 'cameraId': cameraId,
    };
    final r = await _client.post(
      Uri.parse('$kApiBase/api/analyze-frame-multi'),
      headers: _headers,
      body: jsonEncode(body),
    );
    final data = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) throw Exception(data['error'] ?? 'Multi-analysis failed');
    final cats = data['cats'] as List? ?? [];
    return cats.map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }
}

// ============================================================
// STATE
// ============================================================

class AppState extends ChangeNotifier {
  List<Cat> cats = [];
  List<CatAlert> alerts = [];
  Cat? selectedCat;
  Map<String, List<MonitoringPoint>> history = {};
  Map<String, MonitoringPoint> latest = {};
  bool connected = false;
  bool loading = true;
  String? error;

  WebSocketChannel? _channel;
  Timer? _reconnectTimer;
  Timer? _pollTimer;
  int _reconnectAttempts = 0;

  Future<void> init() async {
    loading = true;
    notifyListeners();
    try {
      cats = await ApiService.fetchCats();
      alerts = await ApiService.fetchAlerts();
      if (cats.isNotEmpty) await selectCat(cats.first);
    } catch (e) {
      error = e.toString();
    }
    loading = false;
    notifyListeners();
    _connectWs();
  }

  Future<void> selectCat(Cat cat) async {
    selectedCat = cat;
    notifyListeners();
    try {
      final h = await ApiService.fetchHistory(cat.id);
      history[cat.id] = h;
      if (h.isNotEmpty) latest[cat.id] = h.last; // server returns oldest first
      notifyListeners();
    } catch (_) {}
  }

  void _connectWs() {
    _reconnectTimer?.cancel();
    try {
      final token = AuthService.token;
      final uri = token != null
          ? Uri.parse('$kWsUrl?token=$token')
          : Uri.parse(kWsUrl);
      final channel = WebSocketChannel.connect(uri);
      _channel = channel;
      channel.stream.listen(
        (data) {
          try { _handleWsMessage(jsonDecode(data as String)); } catch (_) {}
        },
        onDone: () => _onWsClose(channel),
        onError: (_) => _onWsClose(channel),
      );
      // Successful connection — reset backoff
      _reconnectAttempts = 0;
      connected = true;
      notifyListeners();
      // Re-fetch latest monitoring point for every cat so "offline" clears immediately
      _refreshAllLatest();
      // Poll every 5 s as a fallback in case WebSocket events are missed
      _pollTimer?.cancel();
      _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) => _refreshAllLatest());
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _onWsClose(WebSocketChannel channel) {
    if (channel != _channel) return; // closed on purpose by logging out, so do not reconnect
    connected = false;
    notifyListeners();
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    _reconnectTimer?.cancel();
    // Exponential backoff: 3s → 6s → 12s → 24s → 48s → max 60s
    final seconds = (_reconnectAttempts < 5)
        ? (3 * (1 << _reconnectAttempts)).clamp(3, 60)
        : 60;
    _reconnectAttempts++;
    _reconnectTimer = Timer(Duration(seconds: seconds), _connectWs);
  }

  /// Re-fetch latest monitoring point for every cat after WebSocket reconnects.
  Future<void> _refreshAllLatest() async {
    for (final cat in cats) {
      try {
        final h = await ApiService.fetchHistory(cat.id, hours: 1);
        if (h.isNotEmpty) {
          final current = latest[cat.id];
          // Only overwrite if DB has newer data than what WebSocket already gave us
          if (current == null || h.last.timestamp.isAfter(current.timestamp)) {
            latest[cat.id] = h.last;
            notifyListeners();
          }
        }
      } catch (_) {}
    }
  }

  /// Called when the app returns to foreground — reconnects immediately.
  void resumeConnection() {
    if (!connected) {
      _reconnectAttempts = 0;
      _connectWs();
    }
  }

  void _handleWsMessage(Map<String, dynamic> msg) {
    switch (msg['type']) {
      case 'monitoring_update':
        final catId = msg['catId'] as String;
        final point = MonitoringPoint.fromJson(msg['data']);
        latest[catId] = point;
        final points = <MonitoringPoint>[...(history[catId] ?? []), point];
        history[catId] = points.sublist(points.length > 50 ? points.length - 50 : 0); // keep the newest 50
        cats = cats.map((c) => c.id == catId
            ? Cat(id: c.id, name: c.name, breed: c.breed, age: c.age,
                  status: c.status, lastSeen: DateTime.now(),
                  referencePhoto: c.referencePhoto,
                  referencePhotoType: c.referencePhotoType,
                  location: c.location, microchipId: c.microchipId,
                  alertThresholds: c.alertThresholds, vetEmail: c.vetEmail,
                  role: c.role)
            : c).toList();
        notifyListeners();
        break;
      case 'alert':
        final alert = CatAlert.fromJson(msg['alert']);
        alerts = [alert, ...alerts].take(100).toList();
        notifyListeners();
        // Push notification for medium and high severity alerts
        if (alert.severity == 'high' || alert.severity == 'medium') {
          final catLabel = alert.catName?.isNotEmpty == true ? alert.catName! : 'Cat';
          final typeLabel = kAlertTypeLabels[alert.type] ?? alert.type;
          NotificationService.showAlert(
            title: '$catLabel — $typeLabel',
            body: alert.message,
            severity: alert.severity,
          );
        }
        break;
      case 'alert_resolved':
        final id = msg['alertId'] as String;
        alerts = alerts.map((a) => a.id == id
            ? CatAlert(id: a.id, message: a.message, severity: a.severity,
                       type: a.type, resolved: true, createdAt: a.createdAt, catName: a.catName)
            : a).toList();
        notifyListeners();
        break;
      case 'cat_added':
        cats = [Cat.fromJson(msg['cat']), ...cats];
        notifyListeners();
        break;
      case 'cat_updated':
        final updated = Cat.fromJson(msg['cat']);
        cats = cats.map((c) => c.id == updated.id ? updated : c).toList();
        if (selectedCat?.id == updated.id) selectedCat = updated;
        notifyListeners();
        break;
      case 'cat_deleted':
        cats = cats.where((c) => c.id != msg['catId']).toList();
        if (selectedCat?.id == msg['catId']) selectedCat = cats.isNotEmpty ? cats.first : null;
        notifyListeners();
        break;
      case 'camera_updated':
        // Trigger live cameras tab to reload its camera list
        notifyListeners();
        break;
      case 'unmapped_track':
        onUnmappedTrack?.call(
          msg['cameraId'] as String,
          msg['cameraName'] as String,
          (msg['trackId'] as num).toInt(),
        );
        break;
    }
  }

  // Set by MainScreen to show the assign banner in UI context
  void Function(String cameraId, String cameraName, int trackId)? onUnmappedTrack;

  Future<void> addCat(Map<String, dynamic> data) async {
    final cat = await ApiService.createCat(data);
    // WS cat_added will update list; just select the new cat
    await selectCat(cat);
    notifyListeners();
  }

  Future<void> updateCat(String id, Map<String, dynamic> data) async {
    final cat = await ApiService.updateCat(id, data);
    cats = cats.map((c) => c.id == id ? cat : c).toList();
    if (selectedCat?.id == id) selectedCat = cat;
    notifyListeners();
  }

  Future<void> deleteCat(String id) async {
    await ApiService.deleteCat(id);
    cats = cats.where((c) => c.id != id).toList();
    if (selectedCat?.id == id) selectedCat = cats.isNotEmpty ? cats.first : null;
    notifyListeners();
  }

  Future<void> clearHistory(String catId) async {
    await ApiService.clearHistory(catId);
    history[catId] = [];
    latest.remove(catId);
    notifyListeners();
  }

  Future<void> resolveAlert(String alertId) async {
    await ApiService.resolveAlert(alertId);
    alerts = alerts.map((a) => a.id == alertId
        ? CatAlert(id: a.id, message: a.message, severity: a.severity,
                   type: a.type, resolved: true, createdAt: a.createdAt, catName: a.catName)
        : a).toList();
    notifyListeners();
  }

  void reset() {
    _reconnectTimer?.cancel();
    _pollTimer?.cancel();
    _channel?.sink.close();
    _channel = null;
    cats = [];
    alerts = [];
    selectedCat = null;
    history = {};
    latest = {};
    connected = false;
    loading = true;
    error = null;
    notifyListeners();
  }

  bool _disposed = false;

  // Requests that finish after the app closes must not update it
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _reconnectTimer?.cancel();
    _pollTimer?.cancel();
    _channel?.sink.close();
    _channel = null;
    super.dispose();
  }
}

// ============================================================
// THEME & UTILITIES
// ============================================================

// Brand colours – keep in sync with React App.css :root (light theme)
const kBgBase  = Color(0xFFF0F5FF);
const kBg2     = Color(0xFFFFFFFF);
const kBg3     = Color(0xFFEEF3FB);
const kBg4     = Color(0xFFE4EAF8);
const kBorder  = Color(0xFFDDE5F5);
const kBorder2 = Color(0xFFC8D5EE);
const kText    = Color(0xFF1A2035);
const kTextMuted = Color(0xFF6B7FA0);
const kPrimary    = Color(0xFF2563EB);
const kPrimaryDk  = Color(0xFF1D4ED8);
const kPrimaryLt  = Color(0xFF3B82F6);
const kSuccess    = Color(0xFF059669);
const kWarning    = Color(0xFFD97706);
const kDanger     = Color(0xFFDC2626);
const kCat        = Color(0xFFEA7C1A);

final _theme = ThemeData(
  useMaterial3: true,
  brightness: Brightness.light,
  colorScheme: const ColorScheme.light(
    primary: kPrimary,
    secondary: kSuccess,
    tertiary: kCat,
    surface: kBg2,
    error: kDanger,
  ),
  scaffoldBackgroundColor: kBgBase,
  cardColor: kBg2,
  dividerColor: kBorder,
  appBarTheme: const AppBarTheme(
    backgroundColor: kBg2,
    foregroundColor: kText,
    elevation: 0,
    shadowColor: Colors.transparent,
    surfaceTintColor: Colors.transparent,
    titleSpacing: 16,
  ),
  bottomNavigationBarTheme: const BottomNavigationBarThemeData(
    backgroundColor: kBg2,
    selectedItemColor: kPrimary,
    unselectedItemColor: kTextMuted,
    type: BottomNavigationBarType.fixed,
    elevation: 0,
    selectedLabelStyle: TextStyle(fontSize: 10, fontWeight: FontWeight.w700),
    unselectedLabelStyle: TextStyle(fontSize: 10),
  ),
  inputDecorationTheme: const InputDecorationTheme(
    filled: true,
    fillColor: kBg3,
    border: OutlineInputBorder(
      borderRadius: BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: kBorder),
    ),
    enabledBorder: OutlineInputBorder(
      borderRadius: BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: kBorder),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: kPrimary, width: 1.5),
    ),
    labelStyle: TextStyle(color: kTextMuted),
    contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 14),
  ),
  checkboxTheme: const CheckboxThemeData(
    fillColor: WidgetStatePropertyAll(kPrimary),
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(4))),
  ),
  elevatedButtonTheme: ElevatedButtonThemeData(
    style: ElevatedButton.styleFrom(
      backgroundColor: kPrimary,
      foregroundColor: Colors.white,
      elevation: 0,
      padding: const EdgeInsets.symmetric(vertical: 14),
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(10))),
      textStyle: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
    ),
  ),
);

Color activityColor(String activity) =>
    kActivityColors[activity.toLowerCase()] ?? const Color(0xFF9CA3AF);

String titleCase(String s) => s
    .split(RegExp(r'[\s_]+'))
    .map((w) => w.isEmpty ? w : w[0].toUpperCase() + w.substring(1))
    .join(' ');

const _kZonePalette = [
  Color(0xFF6C63FF), Color(0xFF3B82F6), Color(0xFF10B981),
  Color(0xFFF59E0B), Color(0xFFEC4899), Color(0xFFEF4444), Color(0xFF8B5CF6),
];

// Dynamic color per camera name — consistent for the same name
Color zoneColor(String zone) {
  if (zone.isEmpty || zone == 'Unknown') return const Color(0xFF9CA3AF);
  return _kZonePalette[zone.hashCode.abs() % _kZonePalette.length];
}

Map<String, Color> buildZoneColorMap(List<String> zones) =>
    { for (final z in zones) z: zoneColor(z) };

Color alertColor(String level) {
  switch (level) {
    case 'critical':
    case 'high':
      return const Color(0xFFEF4444);
    case 'warning':
    case 'medium':
      return const Color(0xFFF59E0B);
    default:
      return const Color(0xFF10B981);
  }
}

String capitalize(String s) => s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

String timeAgo(DateTime? dt) {
  if (dt == null) return 'Never';
  final diff = DateTime.now().difference(dt);
  if (diff.inSeconds < 60) return '${diff.inSeconds}s ago';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return '${diff.inHours}h ago';
  return '${diff.inDays}d ago';
}

void showSnack(BuildContext context, String msg, {bool error = false}) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
    content: Text(msg, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
    backgroundColor: error ? kDanger : kPrimary,
    behavior: SnackBarBehavior.floating,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
    duration: const Duration(seconds: 4),
  ));
}

// ============================================================
// MAIN
// ============================================================

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await NotificationService.init();
  await ServerConfig.load(); // restore saved server URL
  runApp(const CatMonitorApp());
}

class CatMonitorApp extends StatefulWidget {
  const CatMonitorApp({super.key});
  @override
  State<CatMonitorApp> createState() => _CatMonitorAppState();
}

class _CatMonitorAppState extends State<CatMonitorApp> with WidgetsBindingObserver {
  final _state = AppState();
  final _navigatorKey = GlobalKey<NavigatorState>();
  final _mainKey = GlobalKey<_MainScreenState>();
  bool _authLoaded = false;
  bool _loggedIn = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadAuth();
  }

  // Reconnect WebSocket when app returns to foreground
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _loggedIn) {
      _state.resumeConnection();
    }
  }

  Future<void> _loadAuth() async {
    await AuthService.load();
    setState(() {
      _authLoaded = true;
      _loggedIn = AuthService.isLoggedIn;
    });
    if (_loggedIn) {
      _state.init().then((_) {
        if (_state.cats.isEmpty && mounted) _showOnboarding();
      });
    }
  }

  void _onLogin() {
    setState(() => _loggedIn = true);
    _state.init().then((_) {
      if (_state.cats.isEmpty && mounted) _showOnboarding();
    });
  }

  void _showOnboarding() {
    // This widget sits above MaterialApp, so the dialog has to use the navigator's context
    final ctx = _navigatorKey.currentContext;
    if (ctx == null || !_loggedIn) return;
    showDialog(
      context: ctx,
      barrierDismissible: true,
      builder: (_) => _OnboardingDialog(
        onGoToCats: () => _mainKey.currentState?.openTab(2),
        onGoToCameras: () => _mainKey.currentState?.openTab(4),
      ),
    );
  }

  Future<void> _onLogout() async {
    await AuthService.logout();
    _state.reset();
    setState(() => _loggedIn = false);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _state.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _state,
      builder: (context, _) => MaterialApp(
        navigatorKey: _navigatorKey,
        title: 'CatMon',
        theme: _theme,
        debugShowCheckedModeBanner: false,
        home: !_authLoaded
            ? const _LoadingScreen()
            : !_loggedIn
                ? LoginScreen(onLogin: _onLogin)
                : _state.loading
                    ? const _LoadingScreen()
                    : MainScreen(key: _mainKey, state: _state, onLogout: _onLogout),
      ),
    );
  }
}

// ============================================================
// LOGIN SCREEN
// ============================================================

class LoginScreen extends StatefulWidget {
  final VoidCallback onLogin;
  const LoginScreen({super.key, required this.onLogin});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  bool _isRegister = false;
  bool _loading = false;
  bool _rememberMe = true;
  String? _error;

  final _usernameCtrl = TextEditingController();
  final _emailCtrl    = TextEditingController();
  final _passwordCtrl = TextEditingController();

  @override
  void dispose() {
    _usernameCtrl.dispose();
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  void _showServerDialog() {
    final ctrl = TextEditingController(text: ServerConfig.apiBase);
    showDialog(
      context: context,
      builder: (_) => AlertDialog(
        backgroundColor: kBg2,
        title: const Text('Server URL', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(
            controller: ctrl,
            autofocus: true,
            autocorrect: false,
            keyboardType: TextInputType.url,
            style: const TextStyle(fontSize: 13, fontFamily: 'monospace'),
            decoration: const InputDecoration(
              labelText: 'Backend URL',
              hintText: 'http://192.168.x.x:5000',
              prefixIcon: Icon(Icons.dns_outlined, size: 18),
            ),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () async {
              await ServerConfig.save(ctrl.text.trim());
              if (mounted) {
                Navigator.pop(context);
                setState(() {});
              }
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  Future<void> _submit() async {
    final email    = _emailCtrl.text.trim();
    final password = _passwordCtrl.text;
    final username = _usernameCtrl.text.trim();

    if (email.isEmpty || password.isEmpty || (_isRegister && username.isEmpty)) {
      setState(() => _error = 'Please fill in all fields.');
      return;
    }

    setState(() { _loading = true; _error = null; });
    try {
      if (_isRegister) {
        await AuthService.register(username, email, password, rememberMe: _rememberMe);
      } else {
        await AuthService.login(email, password, rememberMe: _rememberMe);
      }
      widget.onLogin();
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFDBEAFE),
      body: Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFFDBEAFE), Color(0xFFEFF6FF), Color(0xFFE0F2FE)],
          ),
        ),
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // Icon
                  Container(
                    width: 72, height: 72,
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(color: kPrimary.withValues(alpha: 0.2)),
                      boxShadow: [BoxShadow(color: kPrimary.withValues(alpha: 0.12), blurRadius: 20, offset: const Offset(0, 6))],
                    ),
                    child: const Icon(Icons.pets, size: 36, color: kPrimary),
                  ),
                  const SizedBox(height: 14),
                  ShaderMask(
                    shaderCallback: (bounds) => const LinearGradient(
                      colors: [kPrimaryDk, kPrimaryLt],
                    ).createShader(bounds),
                    child: const Text('CatMon',
                        style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800, color: Colors.white)),
                  ),
                  const SizedBox(height: 4),
                  const Text('Real-time Cat Behavior Tracking',
                      style: TextStyle(fontSize: 13, color: kTextMuted)),
                  const SizedBox(height: 32),
                  // Tab switcher
                  Container(
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(
                      color: const Color(0xFFE0EAFF),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: kBorder),
                    ),
                    child: Row(children: [
                      _TabBtn(label: 'Sign In',  active: !_isRegister, onTap: () => setState(() { _isRegister = false; _error = null; })),
                      _TabBtn(label: 'Register', active:  _isRegister, onTap: () => setState(() { _isRegister = true;  _error = null; })),
                    ]),
                  ),
                  const SizedBox(height: 20),
                  // Form card
                  Container(
                    padding: const EdgeInsets.all(24),
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.92),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(color: kPrimary.withValues(alpha: 0.12)),
                      boxShadow: [BoxShadow(color: kPrimary.withValues(alpha: 0.10), blurRadius: 32, offset: const Offset(0, 12))],
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (_isRegister) ...[
                          _LoginField(label: 'Username', controller: _usernameCtrl, icon: Icons.person_outline),
                          const SizedBox(height: 14),
                        ],
                        _LoginField(label: _isRegister ? 'Email' : 'Username or Email',
                            controller: _emailCtrl,
                            icon: _isRegister ? Icons.email_outlined : Icons.person_outline,
                            keyboardType: TextInputType.emailAddress),
                        const SizedBox(height: 14),
                        _LoginField(label: 'Password', controller: _passwordCtrl, icon: Icons.lock_outline,
                            obscureText: true, onSubmit: _submit),
                        const SizedBox(height: 12),
                        Row(children: [
                          SizedBox(
                            width: 20, height: 20,
                            child: Checkbox(
                              value: _rememberMe,
                              onChanged: (v) => setState(() => _rememberMe = v ?? false),
                            ),
                          ),
                          const SizedBox(width: 10),
                          GestureDetector(
                            onTap: () => setState(() => _rememberMe = !_rememberMe),
                            child: const Text('Remember me', style: TextStyle(fontSize: 13, color: kTextMuted)),
                          ),
                        ]),
                        if (_error != null) ...[
                          const SizedBox(height: 12),
                          Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: kDanger.withValues(alpha: 0.08),
                              borderRadius: BorderRadius.circular(8),
                              border: Border.all(color: kDanger.withValues(alpha: 0.2)),
                            ),
                            child: Row(children: [
                              const Icon(Icons.error_outline, size: 16, color: kDanger),
                              const SizedBox(width: 8),
                              Expanded(child: Text(_error!, style: const TextStyle(color: kDanger, fontSize: 13))),
                            ]),
                          ),
                        ],
                        const SizedBox(height: 20),
                        ElevatedButton(
                          onPressed: _loading ? null : _submit,
                          child: _loading
                              ? const SizedBox(width: 20, height: 20,
                                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                              : Text(_isRegister ? 'Create Account' : 'Sign In'),
                        ),
                        const SizedBox(height: 12),
                        GestureDetector(
                          onTap: () => setState(() { _isRegister = !_isRegister; _error = null; }),
                          child: Text(
                            _isRegister ? 'Already have an account? Sign in' : 'No account? Register free',
                            textAlign: TextAlign.center,
                            style: const TextStyle(fontSize: 13, color: kPrimary, fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 20),
                  // Server URL button
                  GestureDetector(
                    onTap: _showServerDialog,
                    child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      const Icon(Icons.dns_outlined, size: 13, color: kTextMuted),
                      const SizedBox(width: 5),
                      Flexible(
                        child: Text(
                          ServerConfig.apiBase,
                          style: const TextStyle(fontSize: 11, color: kTextMuted),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      const SizedBox(width: 4),
                      const Icon(Icons.edit_outlined, size: 11, color: kTextMuted),
                    ]),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _TabBtn extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;
  const _TabBtn({required this.label, required this.active, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 9),
          decoration: BoxDecoration(
            color: active ? kPrimary : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
          ),
          child: Text(label, textAlign: TextAlign.center,
              style: TextStyle(
                fontWeight: FontWeight.w700,
                fontSize: 13,
                color: active ? Colors.white : kTextMuted,
              )),
        ),
      ),
    );
  }
}

class _LoginField extends StatelessWidget {
  final String label;
  final TextEditingController controller;
  final IconData icon;
  final bool obscureText;
  final TextInputType keyboardType;
  final VoidCallback? onSubmit;
  const _LoginField({
    required this.label,
    required this.controller,
    required this.icon,
    this.obscureText = false,
    this.keyboardType = TextInputType.text,
    this.onSubmit,
  });
  @override
  Widget build(BuildContext context) {
    return TextField(
      controller: controller,
      obscureText: obscureText,
      keyboardType: keyboardType,
      onSubmitted: onSubmit != null ? (_) => onSubmit!() : null,
      style: const TextStyle(color: kText, fontSize: 14),
      decoration: InputDecoration(
        labelText: label,
        prefixIcon: Icon(icon, size: 18, color: kTextMuted),
      ),
    );
  }
}

// ============================================================
// LOADING SCREEN
// ============================================================

class _LoadingScreen extends StatelessWidget {
  const _LoadingScreen();
  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.pets, size: 52, color: kPrimary),
            SizedBox(height: 16),
            CircularProgressIndicator(color: kPrimary),
            SizedBox(height: 12),
            Text('Connecting to CatMon…', style: TextStyle(color: kTextMuted, fontSize: 14)),
          ],
        ),
      ),
    );
  }
}

// ============================================================
// MAIN SCREEN — 4 tabs
// ============================================================
// ONBOARDING DIALOG
// ============================================================

class _OnboardingDialog extends StatefulWidget {
  final VoidCallback onGoToCats;
  final VoidCallback onGoToCameras;
  const _OnboardingDialog({required this.onGoToCats, required this.onGoToCameras});
  @override
  State<_OnboardingDialog> createState() => _OnboardingDialogState();
}

class _OnboardingDialogState extends State<_OnboardingDialog> {
  int _step = 0;

  @override
  Widget build(BuildContext context) {
    final steps = [
      _OnboardingStep(
        icon: Icons.pets, title: 'Welcome to CatMon!',
        body: 'Your AI-powered cat monitoring system. Let\'s get you set up in two quick steps.',
        primaryLabel: 'Get Started →', onPrimary: () => setState(() => _step = 1),
        secondaryLabel: 'Skip', onSecondary: () => Navigator.pop(context),
      ),
      _OnboardingStep(
        icon: Icons.pets, title: 'Step 1 — Add Your First Cat',
        body: 'Register your cat so the system can track its activity, send alerts, and generate reports.',
        primaryLabel: 'Add Cat', onPrimary: () { Navigator.pop(context); widget.onGoToCats(); },
        secondaryLabel: 'Skip', onSecondary: () => setState(() => _step = 2),
      ),
      _OnboardingStep(
        icon: Icons.videocam_outlined, title: 'Step 2 — Add a Camera',
        body: 'Connect an IP camera or CCTV (RTSP stream) so the AI can detect your cat\'s movements.',
        primaryLabel: 'Go to Cameras', onPrimary: () { Navigator.pop(context); widget.onGoToCameras(); },
        secondaryLabel: 'Done', onSecondary: () => Navigator.pop(context),
      ),
    ];
    final s = steps[_step];
    return AlertDialog(
      backgroundColor: kBg2,
      contentPadding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
      content: SizedBox(
        width: 360,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(s.icon, size: 52, color: kPrimary),
          const SizedBox(height: 16),
          Text(s.title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: kText), textAlign: TextAlign.center),
          const SizedBox(height: 12),
          Text(s.body, style: const TextStyle(fontSize: 13, color: kTextMuted, height: 1.6), textAlign: TextAlign.center),
          const SizedBox(height: 20),
          // Step dots
          Row(mainAxisAlignment: MainAxisAlignment.center, children: List.generate(steps.length, (i) =>
            Container(
              margin: const EdgeInsets.symmetric(horizontal: 3),
              width: 8, height: 8,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: i == _step ? kPrimary : kBorder2,
              ),
            ),
          )),
          const SizedBox(height: 20),
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            OutlinedButton(
              onPressed: s.onSecondary,
              style: OutlinedButton.styleFrom(foregroundColor: kTextMuted, side: const BorderSide(color: kBorder)),
              child: Text(s.secondaryLabel),
            ),
            const SizedBox(width: 10),
            ElevatedButton(
              onPressed: s.onPrimary,
              style: ElevatedButton.styleFrom(backgroundColor: kPrimary, foregroundColor: Colors.white),
              child: Text(s.primaryLabel),
            ),
          ]),
        ]),
      ),
    );
  }
}

class _OnboardingStep {
  final IconData icon;
  final String title, body, primaryLabel, secondaryLabel;
  final VoidCallback onPrimary, onSecondary;
  const _OnboardingStep({
    required this.icon, required this.title, required this.body,
    required this.primaryLabel, required this.secondaryLabel,
    required this.onPrimary, required this.onSecondary,
  });
}

// ============================================================

class MainScreen extends StatefulWidget {
  final AppState state;
  final Future<void> Function() onLogout;
  const MainScreen({super.key, required this.state, required this.onLogout});
  @override
  State<MainScreen> createState() => _MainScreenState();
}

class _MainScreenState extends State<MainScreen> {
  int _tabIndex = 0;
  Map<String, dynamic> _user = AuthService.user ?? {};
  AppState get s => widget.state;

  void openTab(int index) => setState(() => _tabIndex = index);

  @override
  void initState() {
    super.initState();
    widget.state.onUnmappedTrack = _showUnmappedBanner;
    widget.state.addListener(_onStateChanged);
  }

  @override
  void dispose() {
    widget.state.removeListener(_onStateChanged);
    widget.state.onUnmappedTrack = null;
    super.dispose();
  }

  void _onStateChanged() {
    if (mounted) setState(() {});
  }

  void _showUnmappedBanner(String cameraId, String cameraName, int trackId) async {
    if (!mounted) return;

    // Auto-assign when there is exactly one cat registered.
    if (s.cats.length == 1) {
      final cat = s.cats.first;
      try {
        final cameras = await ApiService.fetchCameras();
        final camera = cameras.firstWhere((c) => c.id == cameraId);
        final alreadyMapped = camera.catMappings.any((m) {
          final t = m['trackId'];
          return (t is int ? t : int.tryParse(t.toString())) == trackId;
        });
        if (!alreadyMapped) {
          final updated = [
            ...camera.catMappings.map((m) => {
              'trackId': m['trackId'],
              'catId': m['catId'] is Map ? (m['catId'] as Map)['_id'] : m['catId'],
            }),
            {'trackId': trackId, 'catId': cat.id},
          ];
          await ApiService.updateCamera(cameraId, {'catMappings': updated});
          if (!mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            duration: const Duration(seconds: 4),
            backgroundColor: const Color(0xFF10B981),
            behavior: SnackBarBehavior.floating,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            content: Row(children: [
              const Text('✅', style: TextStyle(fontSize: 18)),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  'Track $trackId on "$cameraName" auto-assigned to ${cat.name}.',
                  style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 13),
                ),
              ),
            ]),
          ));
          return;
        }
      } catch (_) {
        // Fall through to manual prompt below.
      }
    }

    // Multiple cats — show a quick-pick bottom sheet.
    if (!mounted) return;
    showModalBottomSheet(
      context: context,
      backgroundColor: kBg2,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => _AssignTrackSheet(
        cameraId: cameraId,
        cameraName: cameraName,
        trackId: trackId,
        cats: s.cats,
      ),
    );
  }

  void _onProfileUpdate(Map<String, dynamic> updatedUser) {
    setState(() => _user = updatedUser);
  }

  @override
  Widget build(BuildContext context) {
    final unresolvedCount = s.alerts.where((a) => !a.resolved).length;
    final username = _user['username'] as String? ?? 'U';

    return Scaffold(
      appBar: AppBar(
        title: Row(children: [
          const Icon(Icons.pets, size: 20, color: kPrimary),
          const SizedBox(width: 7),
          const Text('CatMon',
              style: TextStyle(fontWeight: FontWeight.w800, color: kPrimary, fontSize: 17)),
          const Spacer(),
          _AppBarBadge(
            label: s.connected ? 'Live' : 'Offline',
            color: s.connected ? kSuccess : kTextMuted,
            icon: s.connected ? Icons.wifi : Icons.wifi_off,
          ),
          const SizedBox(width: 8),
          GestureDetector(
            onTap: () => setState(() => _tabIndex = 6),
            child: Tooltip(
              message: '${_user['username'] ?? ''} — Settings',
              child: CircleAvatar(
                radius: 16,
                backgroundColor: kPrimary,
                child: Text(
                  username[0].toUpperCase(),
                  style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: Colors.white),
                ),
              ),
            ),
          ),
          const SizedBox(width: 4),
          Tooltip(
            message: 'Logout',
            child: IconButton(
              icon: const Icon(Icons.logout, size: 20),
              onPressed: () async { await widget.onLogout(); },
            ),
          ),
        ]),
      ),
      body: IndexedStack(
        index: _tabIndex,
        children: [
          MonitorTab(state: s, onNavigateToReports: () => setState(() => _tabIndex = 5)),
          LiveCamerasTab(onNavigateToCameras: () => setState(() => _tabIndex = 4), appState: s),
          CatsTab(state: s, onNavigateToMonitor: () => setState(() => _tabIndex = 0)),
          AlertsTab(state: s),
          CamerasTab(cats: s.cats),
          ReportsTab(state: s),
          SettingsTab(onProfileUpdate: _onProfileUpdate, state: s),
        ],
      ),
      bottomNavigationBar: BottomNavigationBar(
        currentIndex: _tabIndex,
        onTap: (i) => setState(() => _tabIndex = i),
        items: [
          const BottomNavigationBarItem(icon: Icon(Icons.monitor_heart), label: 'Monitor'),
          const BottomNavigationBarItem(icon: Icon(Icons.live_tv), label: 'Live'),
          const BottomNavigationBarItem(icon: Icon(Icons.pets), label: 'Cats'),
          BottomNavigationBarItem(
            icon: Badge(
              isLabelVisible: unresolvedCount > 0,
              label: Text('$unresolvedCount'),
              child: const Icon(Icons.notifications),
            ),
            label: 'Alerts',
          ),
          const BottomNavigationBarItem(icon: Icon(Icons.videocam), label: 'Cameras'),
          const BottomNavigationBarItem(icon: Icon(Icons.bar_chart), label: 'Reports'),
          const BottomNavigationBarItem(icon: Icon(Icons.settings), label: 'Settings'),
        ],
      ),
    );
  }
}

class _AppBarBadge extends StatelessWidget {
  final String label;
  final Color color;
  final IconData icon;
  const _AppBarBadge({required this.label, required this.color, required this.icon});
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: color.withValues(alpha: 0.22)),
      ),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 11, color: color),
        const SizedBox(width: 4),
        Text(label, style: TextStyle(fontSize: 10, fontWeight: FontWeight.w800, color: color, letterSpacing: 0.3)),
      ]),
    );
  }
}

// ============================================================
// MONITOR TAB
// ============================================================

class MonitorTab extends StatefulWidget {
  final AppState state;
  final VoidCallback onNavigateToReports;
  const MonitorTab({super.key, required this.state, required this.onNavigateToReports});
  @override
  State<MonitorTab> createState() => _MonitorTabState();
}

class _MonitorTabState extends State<MonitorTab> {
  bool _showDashboard = true;

  void _viewDetail(Cat cat) {
    widget.state.selectCat(cat);
    setState(() => _showDashboard = false);
  }

  void _backToDashboard() => setState(() => _showDashboard = true);

  @override
  Widget build(BuildContext context) {
    final state = widget.state;

    if (state.cats.isEmpty) {
      return const Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.pets, size: 56, color: kPrimary),
          SizedBox(height: 12),
          Text('No cats registered', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: kText)),
          SizedBox(height: 4),
          Text('Add a cat in the Cats tab to get started.', style: TextStyle(color: kTextMuted)),
        ]),
      );
    }

    // ── Detail view ──
    if (!_showDashboard && state.selectedCat != null) {
      return Column(children: [
        // Back + cat switcher bar
        Container(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          color: kBg2,
          child: Row(children: [
            TextButton.icon(
              onPressed: _backToDashboard,
              icon: const Icon(Icons.chevron_left, size: 18, color: kPrimary),
              label: const Text('All Cats', style: TextStyle(color: kPrimary, fontSize: 13)),
              style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 8)),
            ),
            const SizedBox(width: 4),
            // Cat switcher pills
            Expanded(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(children: state.cats.map((c) {
                  final isCurrent = c.id == state.selectedCat!.id;
                  return Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: GestureDetector(
                      onTap: () => setState(() => state.selectCat(c)),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 150),
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                        decoration: BoxDecoration(
                          color: isCurrent ? kPrimary : Colors.transparent,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: isCurrent ? kPrimary : kBorder),
                        ),
                        child: Text(c.name,
                          style: TextStyle(
                            fontSize: 12, fontWeight: FontWeight.w600,
                            color: isCurrent ? Colors.white : kTextMuted,
                          )),
                      ),
                    ),
                  );
                }).toList()),
              ),
            ),
          ]),
        ),
        const Divider(height: 1, color: kBorder),
        Expanded(
          child: _CatMonitorView(
            state: state,
            cat: state.selectedCat!,
            onNavigateToReports: widget.onNavigateToReports,
          ),
        ),
      ]);
    }

    // ── Dashboard view ──
    return _AllCatsDashboard(state: state, onViewDetail: _viewDetail);
  }
}

class _AllCatsDashboard extends StatelessWidget {
  final AppState state;
  final void Function(Cat) onViewDetail;
  const _AllCatsDashboard({required this.state, required this.onViewDetail});

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Tab header
        const Row(children: [
          Expanded(child: Text('Live Monitor',
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText, letterSpacing: -0.3))),
        ]),
        const SizedBox(height: 6),
        const Divider(color: kBorder),
        const SizedBox(height: 16),

        // 2-col grid of cat summary cards
        GridView.builder(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            mainAxisExtent: 150, // a height based on the width cut off the last line on phones
            crossAxisSpacing: 14,
            mainAxisSpacing: 14,
          ),
          itemCount: state.cats.length,
          itemBuilder: (context, i) {
            final cat = state.cats[i];
            final pt  = state.latest[cat.id];
            final alertLevel = pt?.alertLevel ?? cat.status;
            final activity   = pt != null ? capitalize(pt.activity) : '—';
            final zone       = pt?.zone ?? '—';
            final isLive     = pt != null;

            return GestureDetector(
              onTap: () => onViewDetail(cat),
              child: Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: kBg2,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: kBorder),
                ),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  // Name row
                  Row(children: [
                    Container(
                      width: 36, height: 36,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(10),
                        gradient: const LinearGradient(
                          colors: [kPrimary, Color(0xFF6366F1)],
                          begin: Alignment.topLeft, end: Alignment.bottomRight,
                        ),
                      ),
                      alignment: Alignment.center,
                      child: Text(cat.name[0].toUpperCase(),
                        style: const TextStyle(fontWeight: FontWeight.w800, color: Colors.white, fontSize: 16)),
                    ),
                    const SizedBox(width: 8),
                    Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(cat.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: kText),
                        overflow: TextOverflow.ellipsis),
                      Row(children: [
                        if (isLive) Container(
                          margin: const EdgeInsets.only(right: 4),
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                          decoration: BoxDecoration(
                            color: kSuccess.withValues(alpha: 0.15),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(color: kSuccess.withValues(alpha: 0.3)),
                          ),
                          child: const Text('LIVE', style: TextStyle(fontSize: 8, fontWeight: FontWeight.w700, color: kSuccess)),
                        ),
                        _StatusBadge(alertLevel),
                      ]),
                    ])),
                  ]),
                  const SizedBox(height: 10),
                  // Zone + Activity mini stats
                  Row(children: [
                    Expanded(child: _DashboardMiniStat(label: 'Zone', value: zone)),
                    const SizedBox(width: 6),
                    Expanded(child: _DashboardMiniStat(label: 'Activity', value: activity,
                      color: kActivityColors[pt?.activity] ?? kTextMuted)),
                  ]),
                  const Spacer(),
                  // Footer
                  Row(children: [
                    Expanded(child: Text(
                      'Seen ${timeAgo(cat.lastSeen)}',
                      style: const TextStyle(fontSize: 10, color: kTextMuted),
                      overflow: TextOverflow.ellipsis,
                    )),
                    const Icon(Icons.chevron_right, size: 14, color: kTextMuted),
                  ]),
                ]),
              ),
            );
          },
        ),
      ],
    );
  }
}

class _DashboardMiniStat extends StatelessWidget {
  final String label, value;
  final Color? color;
  const _DashboardMiniStat({required this.label, required this.value, this.color});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
    decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(8)),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(label, style: const TextStyle(fontSize: 9, color: kTextMuted, letterSpacing: 0.5)),
      const SizedBox(height: 2),
      Text(value, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: color ?? kText),
        overflow: TextOverflow.ellipsis),
    ]),
  );
}

class _CatMonitorView extends StatelessWidget {
  final AppState state;
  final Cat cat;
  final VoidCallback onNavigateToReports;
  const _CatMonitorView(
      {required this.state, required this.cat, required this.onNavigateToReports});

  @override
  Widget build(BuildContext context) {
    final pt = state.latest[cat.id];
    final hist = state.history[cat.id] ?? [];

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Panel header with clear history
        Row(children: [
          Stack(children: [
            Container(
              width: 42, height: 42,
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                    colors: [kPrimary, Color(0xFFA855F7)],
                    begin: Alignment.topLeft, end: Alignment.bottomRight),
                borderRadius: BorderRadius.circular(14),
                boxShadow: [BoxShadow(color: kPrimary.withValues(alpha: 0.35), blurRadius: 10, offset: const Offset(0, 4))],
              ),
              child: Center(
                child: Text(cat.name[0].toUpperCase(),
                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17, color: Colors.white)),
              ),
            ),
            if (pt != null)
              Positioned(bottom: 0, right: 0,
                child: Container(
                  width: 12, height: 12,
                  decoration: BoxDecoration(
                    color: kSuccess, borderRadius: BorderRadius.circular(6),
                    border: Border.all(color: kBgBase, width: 2),
                  ),
                ),
              ),
          ]),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(cat.name,
                  style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
              Text(
                '${cat.breed.isNotEmpty ? cat.breed : 'Unknown'} · ${pt != null ? '🟢 Live' : 'Waiting...'}',
                style: const TextStyle(color: kTextMuted, fontSize: 11),
              ),
            ]),
          ),
          OutlinedButton.icon(
            onPressed: () async {
              final ok = await showDialog<bool>(
                context: context,
                builder: (_) => AlertDialog(
                  backgroundColor: kBg2,
                  title: const Text('Clear History?'),
                  content: Text('Delete all monitoring data for ${cat.name}?'),
                  actions: [
                    TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
                    ElevatedButton(
                      style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFFEF4444)),
                      onPressed: () => Navigator.pop(context, true),
                      child: const Text('Clear'),
                    ),
                  ],
                ),
              );
              if (ok == true) {
                await state.clearHistory(cat.id);
                if (context.mounted) showSnack(context, 'History cleared');
              }
            },
            icon: const Icon(Icons.delete_outline, size: 14),
            label: const Text('Clear History', style: TextStyle(fontSize: 11)),
            style: OutlinedButton.styleFrom(
              foregroundColor: kTextMuted,
              side: const BorderSide(color: kBorder),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            ),
          ),
        ]),
        const SizedBox(height: 12),

        if (pt != null) ...[
          _StatsRow(point: pt),
          const SizedBox(height: 4),
          const SizedBox(height: 12),
          if (pt.behavior != null && pt.behavior!.detectedBehavior.isNotEmpty)
            _BehaviorCard(behavior: pt.behavior!),
          const SizedBox(height: 12),
        ],

        _DistributionChart(
          title: 'Zone Distribution',
          history: hist,
          keySelector: (p) => p.zone,
          colorMap: buildZoneColorMap(hist.map((p) => p.zone).toSet().toList()),
        ),
        const SizedBox(height: 12),
        _DistributionChart(
          title: 'Posture Distribution',
          history: hist,
          keySelector: (p) => p.posture,
          colorMap: const {
            'curled':    kPrimary,
            'stretched': Color(0xFF22D3A5),
            'upright':   Color(0xFF3B82F6),
            'crouched':  Color(0xFFF59E0B),
            'sitting':   Color(0xFFEC4899),
            'unknown':   Color(0xFF6B7280),
          },
        ),
        const SizedBox(height: 12),
        if (hist.isNotEmpty) _ActivityChart(history: hist),
        const SizedBox(height: 12),
        if (hist.isNotEmpty) _ZoneTimeline(history: hist),
        const SizedBox(height: 12),
        // Alert threshold panel (owner only)
        if (cat.status != 'missing') _AlertThresholdPanel(cat: cat, state: state),
        const SizedBox(height: 12),
        // Quick link to Reports
        OutlinedButton.icon(
          onPressed: onNavigateToReports,
          icon: const Icon(Icons.bar_chart, size: 14),
          label: Text('View Full Report for ${cat.name}', style: const TextStyle(fontSize: 12)),
          style: OutlinedButton.styleFrom(
            foregroundColor: kPrimary,
            side: const BorderSide(color: kPrimary),
          ),
        ),
      ],
    );
  }
}

// ── Alert Threshold Panel ─────────────────────────────────────────────────────

class _AlertThresholdPanel extends StatefulWidget {
  final Cat cat;
  final AppState state;
  const _AlertThresholdPanel({required this.cat, required this.state});
  @override
  State<_AlertThresholdPanel> createState() => _AlertThresholdPanelState();
}

class _AlertThresholdPanelState extends State<_AlertThresholdPanel> {
  bool _open   = false;
  bool _saving = false;
  bool _saved  = false;

  late double _sleepHours;
  late double _eatHours;
  late double _disappearHours;

  @override
  void initState() {
    super.initState();
    final t = widget.cat.alertThresholds ?? {};
    _sleepHours     = (t['sleepingTooLongHours'] as num?)?.toDouble() ?? 4;
    _eatHours       = (t['noEatingHours']        as num?)?.toDouble() ?? 12;
    _disappearHours = (t['disappearedHours']      as num?)?.toDouble() ?? 2;
  }

  Future<void> _save() async {
    setState(() { _saving = true; _saved = false; });
    try {
      await ApiService.updateCat(widget.cat.id, {
        'alertThresholds': {
          'sleepingTooLongHours': _sleepHours.round(),
          'noEatingHours':        _eatHours.round(),
          'disappearedHours':     _disappearHours.round(),
        },
      });
      if (mounted) setState(() { _saving = false; _saved = true; });
      await Future.delayed(const Duration(seconds: 2));
      if (mounted) setState(() => _saved = false);
    } catch (e) {
      if (mounted) setState(() => _saving = false);
      if (mounted) showSnack(context, e.toString(), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(color: kBg2, borderRadius: BorderRadius.circular(14), border: Border.all(color: kBorder)),
      clipBehavior: Clip.hardEdge,
      child: Column(children: [
        // Header row
        InkWell(
          onTap: () => setState(() => _open = !_open),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: Row(children: [
              Container(
                width: 32, height: 32,
                decoration: BoxDecoration(color: kDanger.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
                child: const Icon(Icons.notifications_active_outlined, size: 16, color: kDanger),
              ),
              const SizedBox(width: 12),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Text('Alert Thresholds', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: kText)),
                Text(
                  'Sleep ${_sleepHours.round()}h · No eating ${_eatHours.round()}h · Gone ${_disappearHours.round()}h',
                  style: const TextStyle(fontSize: 11, color: kTextMuted),
                ),
              ])),
              Icon(_open ? Icons.keyboard_arrow_up : Icons.keyboard_arrow_down, color: kTextMuted, size: 20),
            ]),
          ),
        ),

        // Expanded content
        if (_open) ...[
          const Divider(height: 1, color: kBorder),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 20),
            child: Column(children: [
              _thresholdSlider('Sleeping too long', Icons.bedtime_outlined, _sleepHours, 1, 24, const Color(0xFF6C63FF),
                  (v) => setState(() => _sleepHours = v)),
              const SizedBox(height: 16),
              _thresholdSlider('No eating alert', Icons.restaurant_outlined, _eatHours, 1, 48, kSuccess,
                  (v) => setState(() => _eatHours = v)),
              const SizedBox(height: 16),
              _thresholdSlider('Disappeared alert', Icons.help_outline, _disappearHours, 1, 24, kDanger,
                  (v) => setState(() => _disappearHours = v)),
              const SizedBox(height: 20),
              Row(children: [
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: _saving ? null : _save,
                    icon: _saving
                        ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : Icon(_saved ? Icons.check_circle : Icons.save_outlined, size: 16),
                    label: Text(_saving ? 'Saving…' : _saved ? 'Saved!' : 'Save Thresholds'),
                  ),
                ),
                const SizedBox(width: 12),
                const Expanded(
                  child: Text('Checked every 10 minutes', style: TextStyle(fontSize: 11, color: kTextMuted), textAlign: TextAlign.center),
                ),
              ]),
            ]),
          ),
        ],
      ]),
    );
  }

  Widget _thresholdSlider(String label, IconData icon, double value, double min, double max, Color color, ValueChanged<double> onChanged) {
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Row(children: [
          Icon(icon, size: 14, color: color),
          const SizedBox(width: 6),
          Text(label, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: kText)),
        ]),
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text('${value.round()}', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: color, height: 1)),
          const Text('h', style: TextStyle(fontSize: 12, color: kTextMuted, height: 1.8)),
        ]),
      ]),
      const SizedBox(height: 6),
      SliderTheme(
        data: SliderTheme.of(context).copyWith(
          activeTrackColor: color,
          thumbColor: color,
          inactiveTrackColor: kBorder,
          overlayColor: color.withValues(alpha: 0.12),
          trackHeight: 4,
        ),
        child: Slider(value: value, min: min, max: max, divisions: (max - min).round(), onChanged: onChanged),
      ),
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text('${min.round()}h', style: const TextStyle(fontSize: 10, color: kTextMuted)),
        Text('${max.round()}h', style: const TextStyle(fontSize: 10, color: kTextMuted)),
      ]),
    ]);
  }
}

// ============================================================
// MONITOR WIDGETS
// ============================================================

class _StatsRow extends StatelessWidget {
  final MonitoringPoint point;
  const _StatsRow({required this.point});

  @override
  Widget build(BuildContext context) {
    return Row(children: [
      _StatChip(icon: '📍', label: 'Zone', value: point.zone,
          unit: '', color: zoneColor(point.zone), matIcon: Icons.location_on),
      const SizedBox(width: 8),
      _StatChip(icon: '🐱', label: 'Posture', value: capitalize(point.posture),
          unit: '', color: const Color(0xFF6366F1), matIcon: Icons.pets),
      const SizedBox(width: 8),
      _StatChip(icon: '🐾', label: 'Activity', value: formatActivity(point.activity),
          unit: '', color: activityColor(point.activity), matIcon: Icons.monitor_heart),
      const SizedBox(width: 8),
      _StatChip(icon: '🔔', label: 'Alert', value: capitalize(point.alertLevel),
          unit: '', color: alertColor(point.alertLevel), matIcon: Icons.notifications),
    ]);
  }
}

class _StatChip extends StatelessWidget {
  final String icon, label, value, unit;
  final Color color;
  final IconData? matIcon;
  const _StatChip(
      {required this.icon, required this.label, required this.value,
       required this.unit, required this.color, this.matIcon});

  @override
  Widget build(BuildContext context) {
    final bg = color.withValues(alpha: 0.08);
    return Expanded(
      child: Container(
        decoration: BoxDecoration(
          color: kBg2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: kBorder),
        ),
        clipBehavior: Clip.hardEdge,
        child: Stack(children: [
          // Top color bar
          Positioned(top: 0, left: 0, right: 0,
            child: Container(height: 3, color: color)),
          // Background tint
          Positioned.fill(
            child: Container(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter, end: Alignment.bottomCenter,
                  colors: [bg, Colors.transparent],
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 16, 8, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(label,
                    style: const TextStyle(
                        color: kTextMuted, fontSize: 9,
                        fontWeight: FontWeight.w700, letterSpacing: 0.6),
                    overflow: TextOverflow.ellipsis),
                Container(
                  width: 26, height: 26,
                  decoration: BoxDecoration(
                    color: bg, borderRadius: BorderRadius.circular(8),
                  ),
                  child: Center(child: matIcon != null
                      ? Icon(matIcon, size: 14, color: color)
                      : Text(icon, style: const TextStyle(fontSize: 13))),
                ),
              ]),
              const SizedBox(height: 6),
              RichText(
                text: TextSpan(
                  text: value,
                  style: TextStyle(
                      color: color, fontWeight: FontWeight.w800, fontSize: 14,
                      letterSpacing: -0.3),
                  children: [
                    if (unit.isNotEmpty)
                      TextSpan(text: ' $unit',
                          style: const TextStyle(
                              color: kTextMuted,
                              fontSize: 9, fontWeight: FontWeight.normal)),
                  ],
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _BehaviorCard extends StatelessWidget {
  final BehaviorAnalysis behavior;
  const _BehaviorCard({required this.behavior});

  @override
  Widget build(BuildContext context) {
    final isHigh = behavior.confidence > 0.7;
    final accentColor = isHigh ? kDanger : kWarning;

    return Container(
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: kBorder),
      ),
      clipBehavior: Clip.hardEdge,
      child: Stack(children: [
        // Left accent bar
        Positioned(top: 0, left: 0, bottom: 0,
          child: Container(width: 3, color: accentColor)),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 14, 14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            // Header row
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              const Row(children: [
                Text('🧠', style: TextStyle(fontSize: 13)),
                SizedBox(width: 6),
                Text('BEHAVIOR ANALYSIS',
                    style: TextStyle(
                        fontWeight: FontWeight.w800, fontSize: 10,
                        color: kPrimaryLt, letterSpacing: 0.6)),
              ]),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: kBg3,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: kBorder2),
                ),
                child: Text('${(behavior.confidence * 100).toInt()}% confidence',
                    style: const TextStyle(color: kTextMuted, fontSize: 10)),
              ),
            ]),
            const SizedBox(height: 10),
            // Detected behavior — prominent
            Text(titleCase(behavior.detectedBehavior),
                style: const TextStyle(
                    fontWeight: FontWeight.w800, fontSize: 18,
                    letterSpacing: -0.3, color: Colors.white)),
            const SizedBox(height: 6),
            Text(titleCase(behavior.description),
                style: const TextStyle(color: kTextMuted, fontSize: 12, height: 1.5)),
            if (behavior.indicators.isNotEmpty) ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 6, runSpacing: 6,
                children: behavior.indicators
                    .map((ind) => Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                          decoration: BoxDecoration(
                            color: kPrimary.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(color: kPrimary.withValues(alpha: 0.2)),
                          ),
                          child: Text(titleCase(ind),
                              style: const TextStyle(
                                  fontSize: 10, color: kPrimaryLt,
                                  fontWeight: FontWeight.w600)),
                        ))
                    .toList(),
              ),
            ],
            if (behavior.recommendation.isNotEmpty) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: kWarning.withValues(alpha: 0.07),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: kWarning.withValues(alpha: 0.18)),
                ),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('💡 ', style: TextStyle(fontSize: 12)),
                  Expanded(
                    child: Text(titleCase(behavior.recommendation),
                        style: const TextStyle(
                            color: Color(0xFFFDE68A), fontSize: 11, height: 1.5)),
                  ),
                ]),
              ),
            ],
          ]),
        ),
      ]),
    );
  }
}


class _DistributionChart extends StatelessWidget {
  final String title;
  final List<MonitoringPoint> history;
  final String Function(MonitoringPoint) keySelector;
  final Map<String, Color> colorMap;
  const _DistributionChart({
    required this.title, required this.history,
    required this.keySelector, required this.colorMap,
  });

  @override
  Widget build(BuildContext context) {
    final counts = <String, int>{};
    for (final p in history) {
      final k = keySelector(p);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    final total = history.length;
    final entries = counts.entries.toList()..sort((a, b) => b.value.compareTo(a.value));

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: kBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title,
            style: const TextStyle(
                fontSize: 11, color: kTextMuted, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        if (entries.isEmpty)
          const Text('No data yet', style: TextStyle(color: kTextMuted, fontSize: 12))
        else
          ...entries.map((e) {
            final pct = total > 0 ? e.value / total : 0.0;
            final col = colorMap[e.key] ?? const Color(0xFF9CA3AF);
            return Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(children: [
                SizedBox(
                  width: 88,
                  child: Text(e.key,
                      style: TextStyle(fontSize: 11, color: col, fontWeight: FontWeight.w600),
                      overflow: TextOverflow.ellipsis),
                ),
                Expanded(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                      value: pct,
                      minHeight: 10,
                      backgroundColor: kBorder,
                      valueColor: AlwaysStoppedAnimation(col),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: 32,
                  child: Text('${(pct * 100).toInt()}%',
                      style: const TextStyle(fontSize: 11, color: kTextMuted)),
                ),
              ]),
            );
          }),
      ]),
    );
  }
}

class _ActivityChart extends StatelessWidget {
  final List<MonitoringPoint> history;
  const _ActivityChart({required this.history});

  @override
  Widget build(BuildContext context) {
    final counts = <String, int>{};
    for (final p in history) { counts[p.activity] = (counts[p.activity] ?? 0) + 1; }
    final total = history.length;
    final entries = counts.entries.toList()..sort((a, b) => b.value.compareTo(a.value));

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: kBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('Activity Distribution',
            style: TextStyle(
                fontSize: 11, color: kTextMuted, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        ...entries.map((e) {
          final pct = e.value / total;
          final col = activityColor(e.key);
          return Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(children: [
              SizedBox(
                width: 72,
                child: Text(capitalize(e.key),
                    style: TextStyle(fontSize: 11, color: col, fontWeight: FontWeight.w600)),
              ),
              Expanded(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    value: pct,
                    minHeight: 10,
                    backgroundColor: kBorder,
                    valueColor: AlwaysStoppedAnimation(col),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                width: 32,
                child: Text('${(pct * 100).toInt()}%',
                    style: const TextStyle(fontSize: 11, color: kTextMuted)),
              ),
            ]),
          );
        }),
      ]),
    );
  }
}

class _ZoneTimeline extends StatelessWidget {
  final List<MonitoringPoint> history;
  const _ZoneTimeline({required this.history});

  // Collapse consecutive same-zone readings into segments
  List<Map<String, dynamic>> _buildSegments() {
    final segments = <Map<String, dynamic>>[];
    for (final pt in history.reversed) {
      if (pt.zone.isEmpty || pt.zone == 'Unknown') continue;
      if (segments.isNotEmpty && segments.last['zone'] == pt.zone) {
        final last = segments.last;
        last['count'] = (last['count'] as int) + 1;
        last['endTime'] = pt.timestamp;
        if (pt.posture.isNotEmpty && !(last['postures'] as List).contains(pt.posture)) {
          (last['postures'] as List).add(pt.posture);
        }
        if (pt.activity.isNotEmpty && !(last['activities'] as List).contains(pt.activity)) {
          (last['activities'] as List).add(pt.activity);
        }
      } else {
        segments.add({
          'zone': pt.zone,
          'startTime': pt.timestamp,
          'endTime': pt.timestamp,
          'count': 1,
          'postures': pt.posture.isNotEmpty ? [pt.posture] : <String>[],
          'activities': pt.activity.isNotEmpty ? [pt.activity] : <String>[],
        });
      }
    }
    return segments.take(10).toList();
  }

  String _elapsed(DateTime start, DateTime end) {
    final secs = start.difference(end).inSeconds.abs();
    if (secs < 60) return '${secs}s';
    if (secs < 3600) return '${secs ~/ 60}m';
    return '${secs ~/ 3600}h ${(secs % 3600) ~/ 60}m';
  }

  @override
  Widget build(BuildContext context) {
    final segments = _buildSegments();
    if (segments.isEmpty) return const SizedBox.shrink();

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: kBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('🗺️ Zone History',
            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
        const SizedBox(height: 12),
        ...segments.asMap().entries.map((entry) {
          final i = entry.key;
          final seg = entry.value;
          final isCurrent = i == 0;
          final color = zoneColor(seg['zone'] as String? ?? '');
          final activities = (seg['activities'] as List).map((a) => titleCase(a as String)).join(', ');
          final postures = (seg['postures'] as List).map((p) => titleCase(p as String)).join(', ');
          final duration = (seg['count'] as int) > 1
              ? _elapsed(seg['startTime'] as DateTime, seg['endTime'] as DateTime)
              : null;
          final timeStr = (seg['startTime'] as DateTime)
              .toLocal()
              .toString()
              .substring(11, 16);

          return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            // Dot + line column
            SizedBox(
              width: 20,
              child: Column(children: [
                Container(
                  width: 12, height: 12,
                  decoration: BoxDecoration(
                    color: color,
                    shape: BoxShape.circle,
                    boxShadow: isCurrent
                        ? [BoxShadow(color: color.withValues(alpha: 0.6), blurRadius: 8)]
                        : null,
                  ),
                ),
                if (i < segments.length - 1)
                  Container(width: 2, height: 44, color: kBorder),
              ]),
            ),
            const SizedBox(width: 10),
            // Content
            Expanded(
              child: Padding(
                padding: EdgeInsets.only(bottom: i < segments.length - 1 ? 0 : 0),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Text(seg['zone'] as String,
                        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: color)),
                    if (isCurrent) ...[
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
                        decoration: BoxDecoration(
                          color: kPrimary.withValues(alpha: 0.2),
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: kPrimary.withValues(alpha: 0.3)),
                        ),
                        child: const Text('Now',
                            style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700,
                                color: kPrimary)),
                      ),
                    ],
                    if (duration != null) ...[
                      const SizedBox(width: 6),
                      Text('⏱ $duration',
                          style: const TextStyle(fontSize: 11, color: kTextMuted)),
                    ],
                  ]),
                  const SizedBox(height: 2),
                  Wrap(spacing: 6, runSpacing: 4, children: [
                    Text(timeStr,
                        style: const TextStyle(fontSize: 11, color: kTextMuted)),
                    if (activities.isNotEmpty)
                      _ZtTag(label: '🐾 $activities'),
                    if (postures.isNotEmpty)
                      _ZtTag(label: '🐱 $postures'),
                  ]),
                  SizedBox(height: i < segments.length - 1 ? 8 : 0),
                ]),
              ),
            ),
          ]);
        }),
      ]),
    );
  }
}

class _ZtTag extends StatelessWidget {
  final String label;
  const _ZtTag({required this.label});
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      decoration: BoxDecoration(
        color: const Color(0xFF22224A),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: kBorder),
      ),
      child: Text(label, style: const TextStyle(fontSize: 10, color: kTextMuted)),
    );
  }
}

// ============================================================
// CATS TAB
// ============================================================

class CatsTab extends StatefulWidget {
  final AppState state;
  final VoidCallback onNavigateToMonitor;
  const CatsTab({super.key, required this.state, required this.onNavigateToMonitor});
  @override
  State<CatsTab> createState() => _CatsTabState();
}

class _CatsTabState extends State<CatsTab> {
  void _showCatDialog({Cat? editing}) {
    showDialog(
      context: context,
      builder: (_) => _CatDialog(
        initial: editing,
        onSave: (data) async {
          try {
            if (editing == null) {
              await widget.state.addCat(data);
              widget.onNavigateToMonitor();
              if (mounted) showSnack(context, '${data['name']} added!');
            } else {
              await widget.state.updateCat(editing.id, data);
              if (mounted) showSnack(context, '${data['name']} updated');
            }
          } catch (e) {
            if (mounted) showSnack(context, 'Error: $e', error: true);
          }
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final cats = widget.state.cats;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Tab header — matches React .tab-header
        Row(children: [
          const Expanded(
            child: Text('All Cats', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText, letterSpacing: -0.3)),
          ),
          ElevatedButton.icon(
            onPressed: () => _showCatDialog(),
            icon: const Icon(Icons.add, size: 14),
            label: const Text('Add Cat', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
            style: ElevatedButton.styleFrom(
              backgroundColor: kPrimary,
              foregroundColor: Colors.white,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              elevation: 2,
            ),
          ),
        ]),
        const SizedBox(height: 6),
        const Divider(color: kBorder),
        const SizedBox(height: 18),

        if (cats.isEmpty)
          const SizedBox(
            height: 300,
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(Icons.pets, size: 60, color: kPrimary),
              SizedBox(height: 14),
              Text('No cats registered yet.', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText)),
              SizedBox(height: 8),
              Text('Click "Add Cat" to register your first cat.', style: TextStyle(color: kTextMuted, fontSize: 14)),
            ]),
          )
        else
          // cats-list: single column, matches React grid minmax(300px,1fr) collapse on mobile
          Column(
            children: cats.asMap().entries.map((entry) {
              final i = entry.key;
              final cat = entry.value;
              final isSelected = widget.state.selectedCat?.id == cat.id;
              return Padding(
                padding: EdgeInsets.only(bottom: i < cats.length - 1 ? 12 : 0),
                child: _CatCard(
                  cat: cat,
                  isSelected: isSelected,
                  onTap: () {
                    widget.state.selectCat(cat);
                    widget.onNavigateToMonitor();
                  },
                  onEdit: cat.isViewer ? null : () => _showCatDialog(editing: cat),
                  onDelete: cat.isViewer ? null : () async {
                    final ok = await showDialog<bool>(
                      context: context,
                      builder: (_) => AlertDialog(
                        backgroundColor: kBg2,
                        title: const Text('Delete cat?'),
                        content: Text('Remove ${cat.name} from monitoring?'),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
                          ElevatedButton(
                            style: ElevatedButton.styleFrom(backgroundColor: kDanger),
                            onPressed: () => Navigator.pop(context, true),
                            child: const Text('Delete'),
                          ),
                        ],
                      ),
                    );
                    if (ok == true) await widget.state.deleteCat(cat.id);
                  },
                ),
              );
            }).toList(),
          ),
      ],
    );
  }
}

class _CatCard extends StatelessWidget {
  final Cat cat;
  final bool isSelected;
  final VoidCallback onTap;
  final VoidCallback? onEdit, onDelete;
  const _CatCard(
      {required this.cat, required this.isSelected,
       required this.onTap, this.onEdit, this.onDelete});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
          color: isSelected ? kPrimary.withValues(alpha: 0.05) : kBg2,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: isSelected ? kPrimary : kBorder),
          boxShadow: isSelected ? [BoxShadow(color: kPrimary.withValues(alpha: 0.15), blurRadius: 12, offset: const Offset(0, 4))] : null,
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
          // Avatar — gradient matching React .cat-avatar
          Container(
            width: 48, height: 48,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              gradient: const LinearGradient(
                colors: [kPrimary, Color(0xFF6366F1)],
                begin: Alignment.topLeft, end: Alignment.bottomRight,
              ),
              boxShadow: [BoxShadow(color: kPrimary.withValues(alpha: 0.25), blurRadius: 12, offset: const Offset(0, 4))],
            ),
            clipBehavior: Clip.antiAlias,
            child: cat.referencePhoto != null
              ? Image.memory(base64Decode(cat.referencePhoto!), fit: BoxFit.cover,
                  errorBuilder: (_, __, ___) => Center(child: Text(cat.name[0].toUpperCase(),
                      style: const TextStyle(fontWeight: FontWeight.w800, color: Colors.white, fontSize: 20))))
              : Center(child: Text(cat.name[0].toUpperCase(),
                  style: const TextStyle(fontWeight: FontWeight.w800, color: Colors.white, fontSize: 20))),
          ),
          const SizedBox(width: 14),
          // cat-info
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              // name + SHARED badge
              Row(children: [
                Flexible(child: Text(cat.name,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: kText),
                    overflow: TextOverflow.ellipsis)),
                if (cat.isViewer) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                    decoration: BoxDecoration(
                      color: kWarning.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(color: kWarning.withValues(alpha: 0.2)),
                    ),
                    child: const Text('SHARED', style: TextStyle(fontSize: 9, fontWeight: FontWeight.w700, color: kWarning)),
                  ),
                ],
              ]),
              const SizedBox(height: 3),
              // cat-meta
              Text(
                '${cat.breed.isNotEmpty ? cat.breed : 'Unknown breed'} · ${cat.age != null ? '${cat.age}y' : '?'}',
                style: const TextStyle(color: kTextMuted, fontSize: 12),
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 8),
              // cat-footer
              Row(children: [
                _StatusBadge(cat.status),
                const SizedBox(width: 8),
                Text('Seen ${timeAgo(cat.lastSeen)}',
                    style: const TextStyle(color: kTextMuted, fontSize: 11)),
              ]),
            ]),
          ),
          // cat-actions column
          if (onEdit != null || onDelete != null)
            Column(mainAxisSize: MainAxisSize.min, children: [
              if (onEdit != null)
                IconButton(
                  icon: const Icon(Icons.edit_outlined, color: kTextMuted, size: 18),
                  onPressed: onEdit,
                  tooltip: 'Edit',
                ),
              if (onDelete != null)
                IconButton(
                  icon: const Icon(Icons.delete_outline, color: kTextMuted, size: 18),
                  onPressed: onDelete,
                  tooltip: 'Delete',
                ),
            ]),
        ]),
      ),
    );
  }
}

class _CatDialog extends StatefulWidget {
  final Cat? initial;
  final Future<void> Function(Map<String, dynamic>) onSave;
  const _CatDialog({this.initial, required this.onSave});
  @override
  State<_CatDialog> createState() => _CatDialogState();
}

class _CatDialogState extends State<_CatDialog> {
  final _nameCtrl = TextEditingController();
  final _breedCtrl = TextEditingController();
  final _ageCtrl = TextEditingController();
  final _microchipCtrl = TextEditingController();
  final _locationCtrl = TextEditingController();
  final _vetEmailCtrl = TextEditingController();
  String _status = 'active';
  String? _photoBase64;
  String _photoType = 'image/jpeg';
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final c = widget.initial;
    if (c != null) {
      _nameCtrl.text      = c.name;
      _breedCtrl.text     = c.breed;
      _ageCtrl.text       = (c.age ?? 0).toString();
      _microchipCtrl.text = c.microchipId ?? '';
      _locationCtrl.text  = c.location ?? '';
      _vetEmailCtrl.text  = c.vetEmail ?? '';
      _status             = c.status;
      _photoBase64        = c.referencePhoto;
      _photoType          = c.referencePhotoType ?? 'image/jpeg';
    } else {
      _ageCtrl.text = '0';
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose(); _breedCtrl.dispose(); _ageCtrl.dispose();
    _microchipCtrl.dispose(); _locationCtrl.dispose(); _vetEmailCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    final result = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
    if (result != null && result.files.single.bytes != null) {
      setState(() {
        _photoBase64 = base64Encode(result.files.single.bytes!);
        _photoType = 'image/${result.files.single.extension ?? 'jpeg'}';
      });
    }
  }

  Future<void> _save() async {
    if (_nameCtrl.text.trim().isEmpty) return;
    if (_breedCtrl.text.trim().isEmpty) return;
    setState(() => _saving = true);
    final data = <String, dynamic>{
      'name':       _nameCtrl.text.trim(),
      'breed':      _breedCtrl.text.trim(),
      'age':        int.tryParse(_ageCtrl.text.trim()) ?? 0,
      'microchipId': _microchipCtrl.text.trim().isEmpty ? null : _microchipCtrl.text.trim(),
      'location':   _locationCtrl.text.trim().isEmpty ? null : _locationCtrl.text.trim(),
      'vetEmail':   _vetEmailCtrl.text.trim().isEmpty ? null : _vetEmailCtrl.text.trim(),
      'status':     _status,
      if (_photoBase64 != null) 'referencePhoto': _photoBase64,
      if (_photoBase64 != null) 'referencePhotoType': _photoType,
    };
    try {
      Navigator.pop(context);
      await widget.onSave(data);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.initial != null;
    return AlertDialog(
      backgroundColor: kBg2,
      title: Text(isEdit ? 'Edit Cat' : 'Add New Cat'),
      content: SizedBox(
        width: 400,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            _field(_nameCtrl, 'Name *'),
            const SizedBox(height: 10),
            _field(_breedCtrl, 'Breed *'),
            const SizedBox(height: 10),
            _field(_ageCtrl, 'Age (years)', type: TextInputType.number),
            const SizedBox(height: 10),
            _field(_microchipCtrl, 'Microchip ID (optional)'),
            const SizedBox(height: 10),
            _field(_locationCtrl, 'Location'),
            const SizedBox(height: 10),
            _field(_vetEmailCtrl, 'Vet Email', type: TextInputType.emailAddress),
            const SizedBox(height: 10),
            // Status dropdown
            DropdownButtonFormField<String>(
              initialValue: _status,
              decoration: _inputDeco('Status'),
              dropdownColor: kBg3,
              items: ['active', 'inactive', 'missing']
                  .map((s) => DropdownMenuItem(value: s, child: Text(capitalize(s))))
                  .toList(),
              onChanged: (v) => setState(() => _status = v ?? 'active'),
            ),
            const SizedBox(height: 12),
            // Reference photo
            Row(children: [
              if (_photoBase64 != null)
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: Image.memory(
                    base64Decode(_photoBase64!),
                    width: 56, height: 56, fit: BoxFit.cover,
                  ),
                ),
              if (_photoBase64 != null) const SizedBox(width: 10),
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _pickPhoto,
                  icon: const Icon(Icons.camera_alt, size: 14),
                  label: Text(_photoBase64 != null ? 'Change Photo' : 'Upload Reference Photo',
                      style: const TextStyle(fontSize: 12)),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: kPrimary,
                    side: const BorderSide(color: kPrimary),
                  ),
                ),
              ),
              if (_photoBase64 != null) ...[
                const SizedBox(width: 8),
                IconButton(
                  icon: const Icon(Icons.close, size: 16, color: kTextMuted),
                  onPressed: () => setState(() => _photoBase64 = null),
                  tooltip: 'Remove photo',
                ),
              ],
            ]),
            const SizedBox(height: 4),
            const Text(
              'Reference photo helps AI auto-identify this cat in camera frames.',
              style: TextStyle(color: kTextMuted, fontSize: 10),
            ),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: kPrimary),
          onPressed: _saving ? null : _save,
          child: Text(isEdit ? 'Update' : 'Add Cat'),
        ),
      ],
    );
  }

  Widget _field(TextEditingController ctrl, String label,
      {TextInputType type = TextInputType.text}) {
    return TextField(
      controller: ctrl,
      keyboardType: type,
      decoration: _inputDeco(label),
      style: const TextStyle(fontSize: 14),
    );
  }

  InputDecoration _inputDeco(String label) => InputDecoration(
        labelText: label,
        filled: true,
        fillColor: kBg3,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: kBorder),
        ),
      );
}

// ============================================================
// ALERTS TAB
// ============================================================

class AlertsTab extends StatelessWidget {
  final AppState state;
  const AlertsTab({super.key, required this.state});

  @override
  Widget build(BuildContext context) {
    final unresolved = state.alerts.where((a) => !a.resolved).toList();
    final resolved = state.alerts.where((a) => a.resolved).toList();

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Tab header — matches React .tab-header
        Row(children: [
          const Expanded(
            child: Text('Alerts', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText, letterSpacing: -0.3)),
          ),
          if (unresolved.isNotEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
              decoration: BoxDecoration(
                color: kDanger.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(20),
              ),
              child: Text('${unresolved.length} unresolved',
                  style: const TextStyle(color: kDanger, fontSize: 12, fontWeight: FontWeight.w700)),
            ),
        ]),
        const SizedBox(height: 6),
        const Divider(color: kBorder),
        const SizedBox(height: 16),

        if (unresolved.isEmpty)
          Container(
            padding: const EdgeInsets.all(36),
            decoration: BoxDecoration(
              color: kSuccess.withValues(alpha: 0.06),
              borderRadius: BorderRadius.circular(16),
            ),
            child: const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(Icons.check_circle_outline, size: 16, color: kSuccess),
              SizedBox(width: 8),
              Text('No active alerts', style: TextStyle(color: kSuccess, fontSize: 14, fontWeight: FontWeight.w600)),
            ]),
          ),
        ...unresolved.map((a) => _AlertCard(
              alert: a,
              onResolve: () => state.resolveAlert(a.id),
            )),
        if (resolved.isNotEmpty) ...[
          const SizedBox(height: 20),
          Text('Resolved (${resolved.length})',
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13, color: kTextMuted)),
          const SizedBox(height: 8),
          ...resolved.take(10).map((a) => _AlertCard(alert: a, resolved: true)),
        ],
      ],
    );
  }
}

class _AlertCard extends StatelessWidget {
  final CatAlert alert;
  final bool resolved;
  final VoidCallback? onResolve;
  const _AlertCard({required this.alert, this.resolved = false, this.onResolve});

  @override
  Widget build(BuildContext context) {
    final color = alertColor(alert.severity);
    final typeLabel = kAlertTypeLabels[alert.type] ?? capitalize(alert.type);

    final isHigh = alert.severity == 'critical' || alert.severity == 'high';
    return Opacity(
      opacity: resolved ? 0.45 : 1.0,
      child: Container(
        margin: const EdgeInsets.only(bottom: 10),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: kBorder),
        ),
        clipBehavior: Clip.antiAlias,
        child: IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Container(width: 4, color: color),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.all(14),
                  color: isHigh && !resolved ? Color.lerp(kBg2, color, 0.06) : kBg2,
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(alert.message,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500)),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (alert.catName != null)
              Text('🐱 ${alert.catName}',
                  style: const TextStyle(color: kTextMuted, fontSize: 11)),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: color.withValues(alpha: 0.3)),
              ),
              child: Text(typeLabel,
                  style: TextStyle(
                      color: color, fontSize: 10, fontWeight: FontWeight.bold)),
            ),
            Text(timeAgo(alert.createdAt),
                style: const TextStyle(color: kTextMuted, fontSize: 11)),
            _StatusBadge(alert.severity),
            // View Clip button
            if (alert.clipPath != null)
              GestureDetector(
                onTap: () async {
                  final messenger = ScaffoldMessenger.of(context);
                  try {
                    final url = await ApiService.getClipLink(alert.id);
                    await launchUrl(url, mode: LaunchMode.externalApplication);
                  } catch (_) {
                    messenger.showSnackBar(
                        const SnackBar(content: Text('Could not open this clip.')));
                  }
                },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: kPrimary.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: kPrimary.withValues(alpha: 0.3)),
                  ),
                  child: const Text('View Clip',
                      style: TextStyle(color: kPrimary, fontSize: 10, fontWeight: FontWeight.bold)),
                ),
              ),
            if (!resolved && onResolve != null)
              GestureDetector(
                onTap: onResolve,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: const Color(0xFF10B981).withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: const Color(0xFF10B981).withValues(alpha: 0.3)),
                  ),
                  child: const Text('Resolve',
                      style: TextStyle(color: Color(0xFF10B981), fontSize: 11, fontWeight: FontWeight.bold)),
                ),
              ),
          ]),        // Wrap (severity/resolve row)
        ]),          // Column
                ),   // inner Container (padding + color)
              ),     // Expanded
            ],       // outer Row children [strip, Expanded]
          ),         // outer Row
        ),           // IntrinsicHeight
      ),             // outer Container
    );               // Opacity
  }
}

// ============================================================
// REPORTS TAB
// ============================================================

// Draws an arc path on a PDF canvas using cubic Bezier approximation.
// PDF coordinate system: origin bottom-left, y increases upward.
void _pdfArc(PdfGraphics c, double cx, double cy, double r, double a0, double a1) {
  const maxStep = pi / 2;
  double angle = a0;
  bool first = true;
  while (angle < a1 - 0.001) {
    final step = min(maxStep, a1 - angle);
    final ca = cos(angle), sa = sin(angle);
    final x0 = cx + r * ca, y0 = cy + r * sa;
    if (first) { c.moveTo(x0, y0); first = false; }
    final k = (4.0 / 3.0) * tan(step / 4);
    final next = angle + step;
    final cb = cos(next), sb = sin(next);
    final x3 = cx + r * cb, y3 = cy + r * sb;
    c.curveTo(x0 - k*r*sa, y0 + k*r*ca, x3 + k*r*sb, y3 - k*r*cb, x3, y3);
    angle += step;
  }
}

class ReportsTab extends StatefulWidget {
  final AppState state;
  const ReportsTab({super.key, required this.state});
  @override
  State<ReportsTab> createState() => _ReportsTabState();
}

class _ReportsTabState extends State<ReportsTab> {
  String _period = 'weekly';
  late DateTime _periodStart;
  late DateTime _periodEnd;
  ActivityReport? _report;
  ActivityTrends? _trends;
  bool _loading = false;
  bool _exporting = false;
  bool _sendingToVet = false;
  String? _error;

  AppState get s => widget.state;
  int get _periodDays => _period == 'daily' ? 1 : _period == 'monthly' ? 30 : 7;

  // ── Date helpers ───────────────────────────────────────────
  void _initDates() {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    switch (_period) {
      case 'daily':
        _periodStart = today;
        _periodEnd   = today;
      case 'monthly':
        _periodStart = DateTime(now.year, now.month, 1);
        _periodEnd   = DateTime(now.year, now.month + 1, 0);
      default: // weekly
        _periodEnd   = today;
        _periodStart = today.subtract(const Duration(days: 6));
    }
  }

  bool get _isCurrentPeriod {
    final now   = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    switch (_period) {
      case 'daily':   return _periodStart == today;
      case 'monthly': return _periodStart.month == today.month && _periodStart.year == today.year;
      default:        return !_periodEnd.isBefore(today);
    }
  }

  String get _dateRangeLabel {
    switch (_period) {
      case 'daily':
        return _isCurrentPeriod
            ? 'Today  •  ${DateFormat('MMM d, yyyy').format(_periodStart)}'
            : DateFormat('MMM d, yyyy').format(_periodStart);
      case 'monthly':
        return DateFormat('MMMM yyyy').format(_periodStart);
      default:
        return '${DateFormat('MMM d').format(_periodStart)} – ${DateFormat('MMM d, yyyy').format(_periodEnd)}';
    }
  }

  void _prev() {
    setState(() {
      switch (_period) {
        case 'daily':
          _periodStart = _periodStart.subtract(const Duration(days: 1));
          _periodEnd   = _periodStart;
        case 'monthly':
          _periodStart = DateTime(_periodStart.year, _periodStart.month - 1, 1);
          _periodEnd   = DateTime(_periodStart.year, _periodStart.month + 1, 0);
        default:
          _periodStart = _periodStart.subtract(const Duration(days: 7));
          _periodEnd   = _periodEnd.subtract(const Duration(days: 7));
      }
    });
    _loadAll();
  }

  void _next() {
    if (_isCurrentPeriod) return;
    final now   = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    setState(() {
      switch (_period) {
        case 'daily':
          _periodStart = _periodStart.add(const Duration(days: 1));
          _periodEnd   = _periodStart;
          if (_periodStart.isAfter(today)) { _periodStart = today; _periodEnd = today; }
        case 'monthly':
          _periodStart = DateTime(_periodStart.year, _periodStart.month + 1, 1);
          _periodEnd   = DateTime(_periodStart.year, _periodStart.month + 1, 0);
          if (_periodEnd.isAfter(today)) _periodEnd = today;
        default:
          _periodEnd   = _periodEnd.add(const Duration(days: 7));
          _periodStart = _periodStart.add(const Duration(days: 7));
          if (_periodEnd.isAfter(today)) {
            _periodEnd   = today;
            _periodStart = today.subtract(const Duration(days: 6));
          }
      }
    });
    _loadAll();
  }

  void _jumpToToday() { _initDates(); _loadAll(); }

  Future<DateTime?> _showMonthPicker(DateTime initial) {
    int selYear  = initial.year;
    int selMonth = initial.month - 1;
    int step = 0; // 0 = year, 1 = month
    final now = DateTime.now();
    const months = ['Jan','Feb','Mar','Apr','May','Jun',
                    'Jul','Aug','Sep','Oct','Nov','Dec'];
    final years = List.generate(now.year - 2019, (i) => 2020 + i);

    return showDialog<DateTime>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => Dialog(
          backgroundColor: Colors.white,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
          insetPadding: const EdgeInsets.symmetric(horizontal: 32, vertical: 80),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 320),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 22, 20, 14),
              child: Column(mainAxisSize: MainAxisSize.min, children: [

                // Header row — title + back arrow on month step
                Row(children: [
                  if (step == 1)
                    GestureDetector(
                      onTap: () => setS(() => step = 0),
                      child: const Padding(
                        padding: EdgeInsets.only(right: 8),
                        child: Icon(Icons.arrow_back_ios, size: 16, color: kPrimary),
                      ),
                    ),
                  Text(
                    step == 0 ? 'Select Year' : 'Select Month',
                    style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: kText),
                  ),
                  if (step == 1) ...[
                    const SizedBox(width: 6),
                    Text('· $selYear',
                        style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: kPrimary)),
                  ],
                ]),
                const SizedBox(height: 16),

                // Step 0: Year grid
                if (step == 0)
                  GridView.count(
                    crossAxisCount: 3,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                    childAspectRatio: 2.4,
                    children: years.map((y) {
                      final sel = y == selYear;
                      return GestureDetector(
                        onTap: () => setS(() { selYear = y; step = 1; }),
                        child: AnimatedContainer(
                          duration: const Duration(milliseconds: 150),
                          decoration: BoxDecoration(
                            color: sel ? kPrimary : Colors.transparent,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: sel ? kPrimary : kBorder),
                          ),
                          alignment: Alignment.center,
                          child: Text('$y', style: TextStyle(
                            fontSize: 13, fontWeight: FontWeight.w600,
                            color: sel ? Colors.white : kText,
                          )),
                        ),
                      );
                    }).toList(),
                  ),

                // Step 1: Month grid
                if (step == 1)
                  GridView.count(
                    crossAxisCount: 3,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                    childAspectRatio: 2.4,
                    children: List.generate(12, (i) {
                      final disabled = selYear == now.year && i > now.month - 1;
                      final sel = i == selMonth;
                      return GestureDetector(
                        onTap: disabled ? null : () => setS(() => selMonth = i),
                        child: AnimatedContainer(
                          duration: const Duration(milliseconds: 150),
                          decoration: BoxDecoration(
                            color: sel ? kPrimary : Colors.transparent,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(
                                color: sel ? kPrimary : kBorder, width: sel ? 1.5 : 1),
                          ),
                          alignment: Alignment.center,
                          child: Text(months[i], style: TextStyle(
                            fontSize: 13,
                            fontWeight: sel ? FontWeight.bold : FontWeight.w500,
                            color: disabled ? kBorder2 : (sel ? Colors.white : kText),
                          )),
                        ),
                      );
                    }),
                  ),

                const SizedBox(height: 18),
                Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                  TextButton(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('Cancel', style: TextStyle(color: kTextMuted, fontSize: 13)),
                  ),
                  if (step == 1) ...[
                    const SizedBox(width: 8),
                    ElevatedButton(
                      onPressed: () => Navigator.pop(ctx, DateTime(selYear, selMonth + 1)),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: kPrimary, foregroundColor: Colors.white, elevation: 0,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                        padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 10),
                      ),
                      child: const Text('OK', style: TextStyle(fontWeight: FontWeight.w700)),
                    ),
                  ],
                ]),
              ]),
            ),
          ),
        ),
      ),
    );
  }

  // 3-step picker: Year → Month → Day (day view locked to chosen month)
  Future<DateTime?> _showDatePicker3Step(DateTime initial) {
    final now   = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    int selYear  = initial.year;
    int selMonth = initial.month - 1;
    DateTime selDay = initial;
    int step = 0;
    const months = ['Jan','Feb','Mar','Apr','May','Jun',
                    'Jul','Aug','Sep','Oct','Nov','Dec'];
    final years = List.generate(now.year - 2019, (i) => 2020 + i);

    return showDialog<DateTime>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) {
          final firstOfMonth = DateTime(selYear, selMonth + 1, 1);
          final lastOfMonth  = DateTime(selYear, selMonth + 2, 0);
          final lastDate = lastOfMonth.isAfter(today) ? today : lastOfMonth;
          final safeDay  = (selDay.isBefore(firstOfMonth) || selDay.isAfter(lastDate))
              ? firstOfMonth : selDay;

          Widget cell(String label, bool sel, bool disabled, VoidCallback? onTap) =>
            GestureDetector(
              onTap: disabled ? null : onTap,
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 150),
                decoration: BoxDecoration(
                  color: sel ? kPrimary : Colors.transparent,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                      color: sel ? kPrimary : kBorder, width: sel ? 1.5 : 1),
                ),
                alignment: Alignment.center,
                child: Text(label, style: TextStyle(
                  fontSize: 13, fontWeight: sel ? FontWeight.bold : FontWeight.w500,
                  color: disabled ? kBorder2 : (sel ? Colors.white : kText),
                )),
              ),
            );

          return Dialog(
            backgroundColor: Colors.white,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
            insetPadding: const EdgeInsets.symmetric(horizontal: 32, vertical: 40),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 360),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 22, 20, 14),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  // Breadcrumb header
                  Row(children: [
                    if (step > 0)
                      GestureDetector(
                        onTap: () => setS(() => step--),
                        child: const Padding(
                          padding: EdgeInsets.only(right: 8),
                          child: Icon(Icons.arrow_back_ios, size: 16, color: kPrimary),
                        ),
                      ),
                    Text(['Select Year','Select Month','Select Date'][step],
                        style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: kText)),
                    if (step >= 1) ...[
                      const SizedBox(width: 6),
                      Text('· $selYear',
                          style: const TextStyle(fontSize: 13, color: kPrimary, fontWeight: FontWeight.w600)),
                    ],
                    if (step == 2) ...[
                      const SizedBox(width: 4),
                      Text(months[selMonth],
                          style: const TextStyle(fontSize: 13, color: kPrimary, fontWeight: FontWeight.w600)),
                    ],
                  ]),
                  const SizedBox(height: 16),

                  // Step 0 — Year grid
                  if (step == 0)
                    GridView.count(
                      crossAxisCount: 3, shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: 8, crossAxisSpacing: 8, childAspectRatio: 2.4,
                      children: years.map((y) => cell(
                        '$y', y == selYear, false,
                        () => setS(() { selYear = y; step = 1; }),
                      )).toList(),
                    ),

                  // Step 1 — Month grid
                  if (step == 1)
                    GridView.count(
                      crossAxisCount: 3, shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: 8, crossAxisSpacing: 8, childAspectRatio: 2.4,
                      children: List.generate(12, (i) => cell(
                        months[i], i == selMonth,
                        selYear == now.year && i > now.month - 1,
                        () => setS(() { selMonth = i; step = 2; }),
                      )),
                    ),

                  // Step 2 — Day calendar locked to selected month
                  if (step == 2)
                    Theme(
                      data: Theme.of(ctx).copyWith(
                        colorScheme: const ColorScheme.light(
                            primary: kPrimary, onPrimary: Colors.white, onSurface: kText),
                      ),
                      child: CalendarDatePicker(
                        key: ValueKey('$selYear-$selMonth'),
                        initialDate: safeDay,
                        firstDate: firstOfMonth,
                        lastDate: lastDate,
                        onDateChanged: (d) => setS(() => selDay = d),
                      ),
                    ),

                  const SizedBox(height: 8),
                  Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                    TextButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('Cancel',
                          style: TextStyle(color: kTextMuted, fontSize: 13)),
                    ),
                    if (step == 2) ...[
                      const SizedBox(width: 8),
                      ElevatedButton(
                        onPressed: () => Navigator.pop(ctx, selDay),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: kPrimary, foregroundColor: Colors.white,
                          elevation: 0,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                          padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 10),
                        ),
                        child: const Text('OK',
                            style: TextStyle(fontWeight: FontWeight.w700)),
                      ),
                    ],
                  ]),
                ]),
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _pickDate() async {
    final now   = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    if (_period == 'daily') {
      final picked = await _showDatePicker3Step(_periodStart);
      if (picked != null && mounted) {
        setState(() { _periodStart = picked; _periodEnd = picked; });
        _loadAll();
      }
    } else if (_period == 'monthly') {
      final picked = await _showMonthPicker(_periodStart);
      if (picked != null && mounted) {
        setState(() {
          _periodStart = DateTime(picked.year, picked.month, 1);
          _periodEnd   = DateTime(picked.year, picked.month + 1, 0);
        });
        _loadAll();
      }
    } else {
      final picked = await _showDatePicker3Step(_periodEnd);
      if (picked != null && mounted) {
        final end = picked.isAfter(today) ? today : picked;
        setState(() {
          _periodEnd   = end;
          _periodStart = end.subtract(const Duration(days: 6));
        });
        _loadAll();
      }
    }
  }

  // ── Data loading ───────────────────────────────────────────
  @override
  void didUpdateWidget(ReportsTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (s.selectedCat?.id != oldWidget.state.selectedCat?.id) _loadAll();
  }

  @override
  void initState() {
    super.initState();
    _initDates();
    if (s.selectedCat != null) _loadAll();
  }

  Future<void> _loadAll() async {
    final cat = s.selectedCat;
    if (cat == null) return;
    setState(() { _loading = true; _error = null; });
    try {
      final results = await Future.wait([
        ApiService.fetchReport(cat.id, _period, startDate: _periodStart, endDate: _periodEnd),
        ApiService.fetchTrends(cat.id, days: _periodDays),
      ]);
      if (mounted) {
        setState(() {
          _report = results[0] as ActivityReport;
          _trends = results[1] as ActivityTrends;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) setState(() { _error = e.toString(); _loading = false; });
    }
  }

  // ── PDF export (matches React PdfReport design) ────────────
  Future<void> _exportPdf() async {
    if (_report == null || s.selectedCat == null) return;
    setState(() => _exporting = true);
    try {
      final cat    = s.selectedCat!;
      final report = _report!;
      final doc    = pw.Document();

      // ── Colours ──
      final blue     = PdfColor.fromHex('#2563EB');
      final blueDk   = PdfColor.fromHex('#1E40AF');
      final bluePale = PdfColor.fromHex('#BFDBFE');
      final bgLight  = PdfColor.fromHex('#EFF6FF');
      final txtMain  = PdfColor.fromHex('#1A2035');
      final txtMuted = PdfColor.fromHex('#6B7FA0');
      final bdr      = PdfColor.fromHex('#DDE5F5');

      // Interpolate between white and a colour — replaces rgba alpha (PDF safe)
      PdfColor heatCol(PdfColor c, double t) => PdfColor(
        1.0 - (1.0 - c.red)   * t,
        1.0 - (1.0 - c.green) * t,
        1.0 - (1.0 - c.blue)  * t,
      );

      PdfColor actCol(String k) {
        switch (k) {
          case 'sleeping':   return PdfColor.fromHex('#6366F1');
          case 'walking':    return PdfColor.fromHex('#3B82F6');
          case 'playing':    return PdfColor.fromHex('#EF4444');
          case 'grooming':   return PdfColor.fromHex('#F59E0B');
          case 'idle':       return PdfColor.fromHex('#6B7280');
          case 'eating':     return PdfColor.fromHex('#10B981');
          case 'fighting':   return PdfColor.fromHex('#F97316');
          case 'scratching': return PdfColor.fromHex('#8B5CF6');
          case 'drinking':   return PdfColor.fromHex('#06B6D4');
          default:           return PdfColor.fromHex('#6B7280');
        }
      }

      // Coloured circular badge with white initial letter
      pw.Widget actBadge(String activity, {double size = 14}) {
        final col = actCol(activity);
        return pw.Container(
          width: size, height: size,
          decoration: pw.BoxDecoration(color: col, shape: pw.BoxShape.circle),
          alignment: pw.Alignment.center,
          child: pw.Text(capitalize(activity)[0],
              style: pw.TextStyle(color: PdfColors.white,
                  fontSize: size * 0.55, fontWeight: pw.FontWeight.bold)),
        );
      }

      final actEntries = report.activityFrequency.entries.toList()
        ..sort((a, b) => b.value.compareTo(a.value));
      final total = report.totalReadings;

      final periodStr = _period == 'daily' ? 'Today'
          : _period == 'monthly' ? 'Last 30 Days' : 'Last 7 Days';

      // ── stat card helper (dark-blue stats bar) ──
      pw.Widget statCard(String label, String value) => pw.Expanded(
        child: pw.Container(
          padding: const pw.EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
            pw.Text(label.toUpperCase(), style: pw.TextStyle(
                color: bluePale, fontSize: 7, fontWeight: pw.FontWeight.bold, letterSpacing: 0.5)),
            pw.SizedBox(height: 4),
            pw.Text(value, style: pw.TextStyle(
                color: PdfColors.white, fontSize: 18, fontWeight: pw.FontWeight.bold)),
          ]),
        ),
      );

      // ── table header cell helper ──
      pw.Widget hdrCell(String label, PdfColor col, {String actKey = ''}) => pw.Padding(
        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 5),
        child: pw.Column(
          mainAxisSize: pw.MainAxisSize.min,
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            if (actKey.isNotEmpty) ...[
              actBadge(actKey, size: 13),
              pw.SizedBox(height: 3),
            ],
            pw.Text(label, style: pw.TextStyle(
                fontSize: 8, fontWeight: pw.FontWeight.bold, color: col)),
          ],
        ),
      );

      doc.addPage(pw.MultiPage(
        pageFormat: PdfPageFormat.a4,
        margin: pw.EdgeInsets.zero,
        build: (ctx) => [

          // ── HEADER ──────────────────────────────────────────
          pw.Container(
            color: blue,
            padding: const pw.EdgeInsets.fromLTRB(28, 22, 28, 22),
            child: pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('CAT MONITOR · ACTIVITY REPORT', style: pw.TextStyle(
                    color: bluePale, fontSize: 8, fontWeight: pw.FontWeight.bold, letterSpacing: 1.2)),
                pw.SizedBox(height: 8),
                pw.Text(cat.name, style: pw.TextStyle(
                    color: PdfColors.white, fontSize: 30, fontWeight: pw.FontWeight.bold)),
                pw.SizedBox(height: 3),
                pw.Text(cat.breed.isEmpty ? 'Unknown Breed' : cat.breed,
                    style: pw.TextStyle(color: bluePale, fontSize: 11)),
              ])),
              pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.end, children: [
                pw.Text(periodStr, style: pw.TextStyle(
                    color: PdfColors.white, fontSize: 13, fontWeight: pw.FontWeight.bold)),
                pw.SizedBox(height: 3),
                pw.Text('Generated ${DateFormat('d MMMM yyyy').format(DateTime.now())}',
                    style: pw.TextStyle(color: bluePale, fontSize: 9)),
              ]),
            ]),
          ),

          // ── STATS BAR ────────────────────────────────────────
          pw.Container(
            color: blueDk,
            padding: const pw.EdgeInsets.fromLTRB(28, 14, 28, 14),
            child: pw.Row(children: [
              statCard('Total Readings', '$total'),
              statCard('Total Alerts', '${report.alertTotal}'),
              statCard('Unresolved', '${report.alertUnresolved}'),
              statCard('Most Common', capitalize(
                  report.mostCommonActivity.isEmpty ? '-' : report.mostCommonActivity)),
            ]),
          ),

          // ── CONTENT ──────────────────────────────────────────
          pw.Padding(
            padding: const pw.EdgeInsets.fromLTRB(28, 22, 28, 28),
            child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [

              // Two-column: donut (left) + frequency bars (right)
              pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [

                // Left: donut chart + legend
                pw.SizedBox(width: 158, child: pw.Column(children: [
                  pw.Stack(
                    alignment: pw.Alignment.center,
                    children: [
                      pw.CustomPaint(
                        size: const PdfPoint(130, 130),
                        painter: (canvas, size) {
                          if (total == 0) return;
                          final cx = size.x / 2;
                          final cy = size.y / 2;
                          const outerR = 52.0, innerR = 31.0;
                          const midR = (outerR + innerR) / 2;
                          double angle = pi / 2; // start at visual top
                          for (final e in actEntries) {
                            if (e.value == 0) continue;
                            final sweep = (e.value / total) * 2 * pi;
                            canvas
                              ..setStrokeColor(actCol(e.key))
                              ..setLineWidth(outerR - innerR);
                            _pdfArc(canvas, cx, cy, midR, angle, angle + sweep);
                            canvas.strokePath();
                            angle += sweep;
                          }
                          // white centre fill
                          canvas.setFillColor(PdfColors.white);
                          _pdfArc(canvas, cx, cy, innerR * 0.78, 0, 2 * pi);
                          canvas.closePath();
                          canvas.fillPath();
                        },
                      ),
                      pw.Column(mainAxisSize: pw.MainAxisSize.min, children: [
                        pw.Text('$total', style: pw.TextStyle(
                            fontSize: 18, fontWeight: pw.FontWeight.bold, color: txtMain)),
                        pw.Text('READINGS', style: pw.TextStyle(
                            fontSize: 7, color: txtMuted, fontWeight: pw.FontWeight.bold, letterSpacing: 0.5)),
                      ]),
                    ],
                  ),
                  pw.SizedBox(height: 8),
                  pw.Text('DISTRIBUTION', style: pw.TextStyle(
                      fontSize: 8, color: txtMuted, fontWeight: pw.FontWeight.bold, letterSpacing: 0.8)),
                  pw.SizedBox(height: 10),
                  // colour legend
                  ...actEntries.map((e) => pw.Padding(
                    padding: const pw.EdgeInsets.only(bottom: 5),
                    child: pw.Row(children: [
                      pw.Container(width: 9, height: 9, decoration: pw.BoxDecoration(
                          color: actCol(e.key), borderRadius: pw.BorderRadius.circular(2))),
                      pw.SizedBox(width: 6),
                      pw.Expanded(child: pw.Text(capitalize(e.key),
                          style: pw.TextStyle(fontSize: 8, color: txtMain))),
                      pw.Text('${(e.value / total * 100).toInt()}%',
                          style: pw.TextStyle(fontSize: 8, color: txtMuted)),
                    ]),
                  )),
                ])),

                pw.SizedBox(width: 20),

                // Right: activity frequency bars
                pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                  pw.Text('ACTIVITY FREQUENCY', style: pw.TextStyle(
                      fontSize: 9, fontWeight: pw.FontWeight.bold, color: txtMuted, letterSpacing: 0.8)),
                  pw.SizedBox(height: 12),
                  ...actEntries.map((e) {
                    final pct = total > 0 ? e.value / total : 0.0;
                    final col = actCol(e.key);
                    return pw.Padding(
                      padding: const pw.EdgeInsets.only(bottom: 10),
                      child: pw.Row(children: [
                        actBadge(e.key, size: 16),
                        pw.SizedBox(width: 6),
                        pw.SizedBox(width: 60, child: pw.Text(capitalize(e.key), style: pw.TextStyle(
                            fontSize: 10, fontWeight: pw.FontWeight.bold, color: txtMain))),
                        pw.Expanded(child: pw.Stack(children: [
                          pw.Container(height: 8, decoration: pw.BoxDecoration(
                              color: bgLight, borderRadius: pw.BorderRadius.circular(4))),
                          pw.Container(height: 8, width: (230 * pct).toDouble(),
                              decoration: pw.BoxDecoration(
                                  color: col, borderRadius: pw.BorderRadius.circular(4))),
                        ])),
                        pw.SizedBox(width: 8),
                        pw.SizedBox(width: 50, child: pw.Text(
                            '${e.value} (${(pct * 100).toInt()}%)',
                            style: pw.TextStyle(fontSize: 9, color: txtMuted),
                            textAlign: pw.TextAlign.right)),
                      ]),
                    );
                  }),
                ])),
              ]),

              pw.SizedBox(height: 18),
              pw.Divider(color: bdr, height: 1),
              pw.SizedBox(height: 16),

              // ── DAILY ACTIVITY HEATMAP ────────────────────────
              if (report.dailyBreakdown.isNotEmpty) ...[
                pw.Text('DAILY ACTIVITY HEATMAP', style: pw.TextStyle(
                    fontSize: 9, fontWeight: pw.FontWeight.bold, color: txtMuted, letterSpacing: 0.8)),
                pw.SizedBox(height: 10),
                pw.Table(
                  border: pw.TableBorder.all(color: bdr, width: 0.5),
                  columnWidths: const {
                    0: pw.FlexColumnWidth(2.0),
                    1: pw.FlexColumnWidth(1.2),
                    2: pw.FlexColumnWidth(1.0),
                    3: pw.FlexColumnWidth(1.2),
                    4: pw.FlexColumnWidth(1.0),
                    5: pw.FlexColumnWidth(1.0),
                  },
                  children: [
                    pw.TableRow(
                      decoration: pw.BoxDecoration(color: PdfColor.fromHex('#F0F5FF')),
                      children: [
                        hdrCell('Date',     txtMuted),
                        hdrCell('Sleeping', actCol('sleeping'), actKey: 'sleeping'),
                        hdrCell('Eating',   actCol('eating'),   actKey: 'eating'),
                        hdrCell('Grooming', actCol('grooming'), actKey: 'grooming'),
                        hdrCell('Playing',  actCol('playing'),  actKey: 'playing'),
                        hdrCell('Walking',  actCol('walking'),  actKey: 'walking'),
                      ],
                    ),
                    ...report.dailyBreakdown.map((d) {
                      pw.Widget cell(String val, PdfColor col, {bool isDate = false}) {
                        final n = int.tryParse(val);
                        final heat = (!isDate && n != null && n > 0)
                            ? heatCol(col, (n / (total > 0 ? total * 0.25 : 1)).clamp(0.12, 0.85))
                            : null;
                        return pw.Container(
                          color: heat,
                          padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                          child: pw.Text(val, style: pw.TextStyle(
                            fontSize: 9,
                            fontWeight: isDate ? pw.FontWeight.bold : pw.FontWeight.normal,
                            color: isDate ? txtMain : (n != null && n > 0 ? txtMain : txtMuted),
                          )),
                        );
                      }
                      return pw.TableRow(children: [
                        cell(d.date,                                  blue, isDate: true),
                        cell('${d.activities['sleeping'] ?? '-'}', actCol('sleeping')),
                        cell('${d.activities['eating']   ?? '-'}', actCol('eating')),
                        cell('${d.activities['grooming'] ?? '-'}', actCol('grooming')),
                        cell('${d.activities['playing']  ?? '-'}', actCol('playing')),
                        cell('${d.activities['walking']  ?? '-'}', actCol('walking')),
                      ]);
                    }),
                  ],
                ),
                pw.SizedBox(height: 6),
                pw.Row(children: [
                  pw.Text('Intensity:', style: pw.TextStyle(fontSize: 8, color: txtMuted)),
                  pw.SizedBox(width: 6),
                  ...[0.12, 0.35, 0.60, 0.85].map((t) => pw.Container(
                    width: 18, height: 8, margin: const pw.EdgeInsets.only(right: 3),
                    decoration: pw.BoxDecoration(
                      color: heatCol(const PdfColor(0.37, 0.39, 0.95), t),
                      borderRadius: pw.BorderRadius.circular(2),
                    ),
                  )),
                  pw.SizedBox(width: 4),
                  pw.Text('Low > High', style: pw.TextStyle(fontSize: 8, color: txtMuted)),
                ]),
                pw.SizedBox(height: 16),
                pw.Divider(color: bdr, height: 1),
                pw.SizedBox(height: 16),
              ],

              // ── ALERT SUMMARY ─────────────────────────────────
              if (report.alertTotal > 0) ...[
                pw.Text('ALERT SUMMARY', style: pw.TextStyle(
                    fontSize: 9, fontWeight: pw.FontWeight.bold, color: txtMuted, letterSpacing: 0.8)),
                pw.SizedBox(height: 10),
                pw.Wrap(spacing: 8, runSpacing: 8,
                  children: report.alertByType.entries
                      .where((e) => kAlertTypeLabels.containsKey(e.key))
                      .map((e) {
                    final isDanger = e.key == 'health_emergency';
                    final col    = isDanger ? PdfColor.fromHex('#EF4444') : PdfColor.fromHex('#D97706');
                    final bgCol  = isDanger ? PdfColor.fromHex('#FEE2E2') : PdfColor.fromHex('#FEF3C7');
                    final bdrCol = isDanger ? PdfColor.fromHex('#FCA5A5') : PdfColor.fromHex('#FCD34D');
                    return pw.Container(
                      padding: const pw.EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                      decoration: pw.BoxDecoration(
                        color: bgCol,
                        borderRadius: pw.BorderRadius.circular(8),
                        border: pw.Border.all(color: bdrCol, width: 1),
                      ),
                      child: pw.Row(mainAxisSize: pw.MainAxisSize.min, children: [
                        pw.Text(kAlertTypeLabels[e.key]!, style: pw.TextStyle(
                            fontSize: 10, color: col, fontWeight: pw.FontWeight.bold)),
                        pw.SizedBox(width: 8),
                        pw.Text('${e.value}×', style: pw.TextStyle(
                            fontSize: 11, color: col, fontWeight: pw.FontWeight.bold)),
                      ]),
                    );
                  }).toList(),
                ),
                pw.SizedBox(height: 16),

                // ── RECENT ALERTS ──────────────────────────────
                pw.Text('RECENT ALERTS', style: pw.TextStyle(
                    fontSize: 9, fontWeight: pw.FontWeight.bold, color: txtMuted, letterSpacing: 0.8)),
                pw.SizedBox(height: 8),
                ...report.recentAlerts.take(8).map((a) {
                  final col = (a.severity == 'high' || a.severity == 'critical')
                      ? PdfColor.fromHex('#EF4444')
                      : PdfColor.fromHex('#F59E0B');
                  final label = kAlertTypeLabels[a.type] ?? capitalize(a.type);
                  return pw.Container(
                    margin: const pw.EdgeInsets.only(bottom: 7),
                    decoration: pw.BoxDecoration(border: pw.Border.all(color: bdr, width: 0.5)),
                    child: pw.Row(children: [
                      pw.Container(width: 4, height: 36, color: col),
                      pw.Expanded(child: pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        child: pw.Row(children: [
                          pw.Expanded(child: pw.Text(label, style: pw.TextStyle(
                              fontSize: 10, fontWeight: pw.FontWeight.bold, color: txtMain))),
                          pw.Text(DateFormat('M/d/yyyy').format(a.createdAt),
                              style: pw.TextStyle(fontSize: 9, color: txtMuted)),
                          if (a.resolved) ...[
                            pw.SizedBox(width: 8),
                            pw.Text('Resolved', style: pw.TextStyle(
                                fontSize: 8, color: PdfColor.fromHex('#059669'),
                                fontWeight: pw.FontWeight.bold)),
                          ],
                        ]),
                      )),
                    ]),
                  );
                }),
                pw.SizedBox(height: 16),
                pw.Divider(color: bdr, height: 1),
                pw.SizedBox(height: 8),
              ],

              // ── FOOTER ────────────────────────────────────────
              pw.Row(mainAxisAlignment: pw.MainAxisAlignment.spaceBetween, children: [
                pw.Text('CatMon · Automated Activity Report',
                    style: pw.TextStyle(fontSize: 8, color: txtMuted)),
                pw.Text('Generated ${DateFormat('d MMMM yyyy').format(DateTime.now())} · $periodStr',
                    style: pw.TextStyle(fontSize: 8, color: txtMuted)),
              ]),
            ]),
          ),
        ],
      ));

      await Printing.sharePdf(
        bytes: await doc.save(),
        filename: 'CatMon_${cat.name}_${_period}_${DateFormat('yyyyMMdd').format(_periodStart)}.pdf',
      );
    } catch (e) {
      if (mounted) showSnack(context, 'Export failed: $e', error: true);
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  Future<void> _sendToVet() async {
    final cat = s.selectedCat;
    if (_report == null || cat == null) return;
    if (cat.vetEmail == null || cat.vetEmail!.isEmpty) {
      showSnack(context, 'No Vet Email Set — Edit The Cat Profile To Add One.', error: true);
      return;
    }
    setState(() => _sendingToVet = true);
    try {
      // Build same PDF as _exportPdf but return bytes
      final doc = pw.Document();
      final blue     = PdfColor.fromHex('#2563EB');
      final blueDk   = PdfColor.fromHex('#1E40AF');
      final bluePale = PdfColor.fromHex('#BFDBFE');
      final bgLight  = PdfColor.fromHex('#EFF6FF');
      final txtMain  = PdfColor.fromHex('#1A2035');
      final txtMuted = PdfColor.fromHex('#6B7FA0');
      PdfColor actCol(String k) {
        switch (k) {
          case 'sleeping': return PdfColor.fromHex('#6366F1');
          case 'walking':  return PdfColor.fromHex('#3B82F6');
          case 'playing':  return PdfColor.fromHex('#EF4444');
          case 'grooming': return PdfColor.fromHex('#F59E0B');
          case 'idle':     return PdfColor.fromHex('#6B7280');
          case 'eating':   return PdfColor.fromHex('#10B981');
          default:         return PdfColor.fromHex('#6B7280');
        }
      }
      final report   = _report!;
      final total    = report.totalReadings;
      final actEntries = report.activityFrequency.entries.toList()
        ..sort((a, b) => b.value.compareTo(a.value));
      final periodStr = _period == 'daily' ? 'Today'
          : _period == 'monthly' ? 'Last 30 Days' : 'Last 7 Days';
      pw.Widget actBadge(String activity, {double size = 14}) => pw.Container(
        width: size, height: size,
        decoration: pw.BoxDecoration(color: actCol(activity), shape: pw.BoxShape.circle),
        alignment: pw.Alignment.center,
        child: pw.Text(capitalize(activity)[0],
            style: pw.TextStyle(color: PdfColors.white,
                fontSize: size * 0.55, fontWeight: pw.FontWeight.bold)),
      );
      doc.addPage(pw.MultiPage(
        pageFormat: PdfPageFormat.a4,
        margin: pw.EdgeInsets.zero,
        build: (ctx) => [
          pw.Container(color: blue, padding: const pw.EdgeInsets.fromLTRB(28,22,28,22),
            child: pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('CAT MONITOR · ACTIVITY REPORT', style: pw.TextStyle(color: bluePale, fontSize: 8, fontWeight: pw.FontWeight.bold)),
                pw.SizedBox(height: 8),
                pw.Text(cat.name, style: pw.TextStyle(color: PdfColors.white, fontSize: 30, fontWeight: pw.FontWeight.bold)),
                pw.SizedBox(height: 3),
                pw.Text(cat.breed.isEmpty ? 'Unknown Breed' : cat.breed, style: pw.TextStyle(color: bluePale, fontSize: 11)),
              ])),
              pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.end, children: [
                pw.Text(periodStr, style: pw.TextStyle(color: PdfColors.white, fontSize: 13, fontWeight: pw.FontWeight.bold)),
                pw.SizedBox(height: 3),
                pw.Text('Generated ${DateFormat('d MMMM yyyy').format(DateTime.now())}', style: pw.TextStyle(color: bluePale, fontSize: 9)),
              ]),
            ])),
          pw.Container(color: blueDk, padding: const pw.EdgeInsets.fromLTRB(28,14,28,14),
            child: pw.Row(children: [
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('TOTAL READINGS', style: pw.TextStyle(color: bluePale, fontSize: 7, fontWeight: pw.FontWeight.bold)),
                pw.Text('$total', style: pw.TextStyle(color: PdfColors.white, fontSize: 18, fontWeight: pw.FontWeight.bold)),
              ])),
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('MOST COMMON', style: pw.TextStyle(color: bluePale, fontSize: 7, fontWeight: pw.FontWeight.bold)),
                pw.Text(capitalize(report.mostCommonActivity.isEmpty ? '-' : report.mostCommonActivity),
                    style: pw.TextStyle(color: PdfColors.white, fontSize: 18, fontWeight: pw.FontWeight.bold)),
              ])),
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('TOTAL ALERTS', style: pw.TextStyle(color: bluePale, fontSize: 7, fontWeight: pw.FontWeight.bold)),
                pw.Text('${report.alertTotal}', style: pw.TextStyle(color: PdfColors.white, fontSize: 18, fontWeight: pw.FontWeight.bold)),
              ])),
              pw.Expanded(child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.Text('UNRESOLVED', style: pw.TextStyle(color: bluePale, fontSize: 7, fontWeight: pw.FontWeight.bold)),
                pw.Text('${report.alertUnresolved}', style: pw.TextStyle(color: PdfColors.white, fontSize: 18, fontWeight: pw.FontWeight.bold)),
              ])),
            ])),
          pw.Padding(padding: const pw.EdgeInsets.fromLTRB(28,22,28,28),
            child: pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
              pw.Text('ACTIVITY FREQUENCY', style: pw.TextStyle(fontSize: 9, fontWeight: pw.FontWeight.bold, color: txtMuted, letterSpacing: 0.8)),
              pw.SizedBox(height: 12),
              ...actEntries.map((e) {
                final pct = total > 0 ? e.value / total : 0.0;
                return pw.Padding(padding: const pw.EdgeInsets.only(bottom: 10),
                  child: pw.Row(children: [
                    actBadge(e.key, size: 16),
                    pw.SizedBox(width: 6),
                    pw.SizedBox(width: 70, child: pw.Text(capitalize(e.key),
                        style: pw.TextStyle(fontSize: 10, fontWeight: pw.FontWeight.bold, color: txtMain))),
                    pw.Expanded(child: pw.Stack(children: [
                      pw.Container(height: 8, decoration: pw.BoxDecoration(color: bgLight, borderRadius: pw.BorderRadius.circular(4))),
                      pw.Container(height: 8, width: (230 * pct).toDouble(),
                          decoration: pw.BoxDecoration(color: actCol(e.key), borderRadius: pw.BorderRadius.circular(4))),
                    ])),
                    pw.SizedBox(width: 8),
                    pw.Text('${e.value} (${(pct*100).toInt()}%)', style: pw.TextStyle(fontSize: 9, color: txtMuted)),
                  ]));
              }),
              pw.SizedBox(height: 16),
              pw.Row(mainAxisAlignment: pw.MainAxisAlignment.spaceBetween, children: [
                pw.Text('CatMon · Automated Activity Report', style: pw.TextStyle(fontSize: 8, color: txtMuted)),
                pw.Text('Generated ${DateFormat('d MMMM yyyy').format(DateTime.now())} · $periodStr', style: pw.TextStyle(fontSize: 8, color: txtMuted)),
              ]),
            ])),
        ],
      ));

      final pdfBytes = await doc.save();
      final pdfBase64 = base64Encode(pdfBytes);
      try {
        await ApiService.sendPdfToVet(
          catId: cat.id,
          pdfBase64: pdfBase64,
          period: _period,
          dateLabel: _dateRangeLabel,
        );
        if (mounted) showSnack(context, 'Report Sent To ${cat.vetEmail}');
      } catch (e) {
        if (mounted) showSnack(context, 'Failed To Send Report: $e', error: true);
      }
    } catch (e) {
      if (mounted) showSnack(context, 'PDF Generation Failed — Please Try Again.', error: true);
    } finally {
      if (mounted) setState(() => _sendingToVet = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (s.cats.isEmpty) {
      return const Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.bar_chart, size: 48, color: kPrimary),
          SizedBox(height: 12),
          Text('No cats registered', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        ]),
      );
    }

    if (s.selectedCat == null) {
      return const Center(child: Text('Select a cat to view reports'));
    }

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // Tab header
        Row(children: [
          const Expanded(
            child: Text('Activity Reports', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText, letterSpacing: -0.3)),
          ),
          // Send to Vet button — always visible
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: ElevatedButton.icon(
              onPressed: (_report == null || _sendingToVet) ? null : _sendToVet,
              icon: _sendingToVet
                  ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Icon(Icons.local_hospital_outlined, size: 15),
              label: Text(_sendingToVet ? 'Sending…' : 'Send to Vet',
                  style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF059669),
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                elevation: 0,
              ),
            ),
          ),
          // Export PDF button
          ElevatedButton.icon(
            onPressed: (_report == null || _exporting) ? null : _exportPdf,
            icon: _exporting
                ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.picture_as_pdf_outlined, size: 15),
            label: Text(_exporting ? 'Exporting…' : 'Export PDF', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
            style: ElevatedButton.styleFrom(
              backgroundColor: kDanger,
              foregroundColor: Colors.white,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              elevation: 0,
            ),
          ),
        ]),
        const SizedBox(height: 6),
        const Divider(color: kBorder),
        const SizedBox(height: 14),

        // Cat selector if multiple
        if (s.cats.length > 1) ...[
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: s.cats.map((c) {
                final sel = s.selectedCat?.id == c.id;
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: GestureDetector(
                    onTap: () { s.selectCat(c); _loadAll(); },
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(
                        color: sel ? kPrimary : kBg2,
                        borderRadius: BorderRadius.circular(20),
                        border: Border.all(color: sel ? kPrimary : kBorder),
                      ),
                      child: Text(c.name,
                          style: TextStyle(fontSize: 12,
                              color: sel ? Colors.white : kTextMuted,
                              fontWeight: sel ? FontWeight.bold : FontWeight.normal)),
                    ),
                  ),
                );
              }).toList(),
            ),
          ),
          const SizedBox(height: 12),
        ],

        // Period selector
        Row(children: ['daily', 'weekly', 'monthly'].map((p) {
          final sel = _period == p;
          return Padding(
            padding: const EdgeInsets.only(right: 8),
            child: GestureDetector(
              onTap: () {
                setState(() => _period = p);
                _initDates();
                _loadAll();
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                decoration: BoxDecoration(
                  color: sel ? kPrimary : kBg2,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: sel ? kPrimary : kBorder),
                ),
                child: Text(capitalize(p),
                    style: TextStyle(
                        fontSize: 12,
                        color: sel ? Colors.white : kTextMuted,
                        fontWeight: sel ? FontWeight.bold : FontWeight.normal)),
              ),
            ),
          );
        }).toList()),
        const SizedBox(height: 12),

        // ── Date navigation ──
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
          decoration: BoxDecoration(
            color: kBg2,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: kBorder),
          ),
          child: Row(children: [
            // Prev
            IconButton(
              icon: const Icon(Icons.chevron_left, size: 20, color: kPrimary),
              onPressed: _prev,
              tooltip: 'Previous',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
            ),
            // Date label — tap to open date/month picker
            Expanded(child: GestureDetector(
              onTap: _pickDate,
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 5, horizontal: 10),
                decoration: BoxDecoration(
                  color: kPrimary.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Flexible(child: Text(
                      _dateRangeLabel,
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: kText),
                    )),
                    const SizedBox(width: 5),
                    const Icon(Icons.calendar_month_outlined, size: 14, color: kPrimary),
                  ],
                ),
              ),
            )),
            // Jump-to-current icon (only when not on the current period)
            if (!_isCurrentPeriod)
              Tooltip(
                message: 'Go to current period',
                child: IconButton(
                  icon: const Icon(Icons.calendar_today_outlined, size: 16, color: kPrimary),
                  onPressed: _jumpToToday,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                ),
              ),
            // Next
            IconButton(
              icon: Icon(Icons.chevron_right, size: 20, color: _isCurrentPeriod ? kBorder2 : kPrimary),
              onPressed: _isCurrentPeriod ? null : _next,
              tooltip: 'Next',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
            ),
          ]),
        ),

        const SizedBox(height: 16),

        if (_loading)
          const Center(child: Padding(
            padding: EdgeInsets.all(32),
            child: CircularProgressIndicator(),
          ))
        else if (_error != null)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: const Color(0xFFEF4444).withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Text('Error: $_error', style: const TextStyle(color: Color(0xFFEF4444))),
          )
        else if (_report != null)
          _ReportContent(report: _report!, trends: _trends),
      ],
    );
  }
}

class _ReportContent extends StatelessWidget {
  final ActivityReport report;
  final ActivityTrends? trends;
  const _ReportContent({required this.report, this.trends});

  @override
  Widget build(BuildContext context) {
    final actEntries = report.activityFrequency.entries.toList()
      ..sort((a, b) => b.value.compareTo(a.value));

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      // Summary stat cards — 2×2 grid so labels have room to breathe
      Row(children: [
        _MiniStat(label: 'Total Readings', value: '${report.totalReadings}',
            icon: '', matIcon: Icons.bar_chart, color: kPrimary),
        const SizedBox(width: 8),
        _MiniStat(
            label: 'Most Common',
            value: capitalize(report.mostCommonActivity.isEmpty ? '—' : report.mostCommonActivity),
            icon: '', matIcon: Icons.pets,
            color: activityColor(report.mostCommonActivity)),
      ]),
      const SizedBox(height: 8),
      Row(children: [
        _MiniStat(label: 'Total Alerts', value: '${report.alertTotal}',
            icon: '', matIcon: Icons.notifications,
            color: report.alertTotal > 0 ? kWarning : kSuccess),
        const SizedBox(width: 8),
        _MiniStat(label: 'Unresolved', value: '${report.alertUnresolved}',
            icon: '', matIcon: Icons.warning_amber_rounded,
            color: report.alertUnresolved > 0 ? kDanger : kSuccess),
      ]),
      const SizedBox(height: 16),

      // Activity frequency line chart
      _ChartContainer(
        title: 'Activity Frequency',
        child: actEntries.isEmpty
            ? const Center(child: Text('No data', style: TextStyle(color: kTextMuted)))
            : _ActivityFreqChart(entries: actEntries),
      ),
      const SizedBox(height: 12),

      // Activity distribution (colored bars)
      _ChartContainer(
        title: 'Activity Distribution',
        child: actEntries.isEmpty
            ? const Center(child: Text('No data', style: TextStyle(color: kTextMuted)))
            : _ActivityDistBars(entries: actEntries),
      ),
      const SizedBox(height: 12),

      // Daily trend chart
      if (report.dailyBreakdown.any((d) => d.avgHeartRate != null)) ...[
        _ChartContainer(
          title: 'Daily Avg Heart Rate & Temperature',
          child: _DailyTrendChart(breakdown: report.dailyBreakdown),
        ),
        const SizedBox(height: 12),
      ],

      // Daily breakdown table
      if (report.dailyBreakdown.isNotEmpty) ...[
        _ChartContainer(
          title: 'Daily Activity Breakdown',
          child: _DailyBreakdownTable(breakdown: report.dailyBreakdown),
        ),
        const SizedBox(height: 12),
      ],

      // Trend vs previous period
      if (trends != null) ...[
        _ChartContainer(
          title: 'Trends vs Previous Period',
          child: _TrendSection(trends: trends!),
        ),
        const SizedBox(height: 12),
      ],

      // Alert summary — only known types
      if (report.alertByType.keys.any((t) => kAlertTypeLabels.containsKey(t))) ...[
        _ChartContainer(
          title: 'Alert Summary',
          child: _AlertSummarySection(
            byType: report.alertByType,
            recentAlerts: report.recentAlerts,
          ),
        ),
        const SizedBox(height: 12),
      ],

      if (report.totalReadings == 0)
        Container(
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(
            color: kBg2,
            borderRadius: BorderRadius.circular(12),
          ),
          child: const Center(
            child: Text('No monitoring data for this period.',
                style: TextStyle(color: kTextMuted)),
          ),
        ),
    ]);
  }
}

class _TrendSection extends StatelessWidget {
  final ActivityTrends trends;
  const _TrendSection({required this.trends});

  @override
  Widget build(BuildContext context) {
    final rows = <Widget>[];

    // Overall data volume
    rows.add(_TrendRow(label: 'Total Readings', item: trends.dataTrend, icon: '📊'));
    rows.add(_TrendRow(label: 'Total Alerts',   item: trends.alertTrend, icon: '🔔',
        invertColor: true)); // more alerts = bad

    if (rows.isNotEmpty) rows.add(const Divider(color: kBorder, height: 20));

    // Per-activity trends, sorted by current count descending
    final actEntries = trends.activityTrends.entries.toList()
      ..sort((a, b) => b.value.current.compareTo(a.value.current));

    for (final e in actEntries) {
      final emoji = kActivityEmoji[e.key] ?? '🐾';
      rows.add(_TrendRow(label: '$emoji ${capitalize(e.key)}', item: e.value));
    }

    if (actEntries.isEmpty) {
      rows.add(const Text('No activity data for comparison.',
          style: TextStyle(color: kTextMuted, fontSize: 12)));
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Comparing last ${trends.periodDays} days vs prior ${trends.periodDays} days',
            style: const TextStyle(color: kTextMuted, fontSize: 11)),
        const SizedBox(height: 10),
        ...rows,
      ],
    );
  }
}

class _TrendRow extends StatelessWidget {
  final String label;
  final TrendItem item;
  final String icon;
  final bool invertColor; // true = increase is bad (e.g. alerts)

  const _TrendRow({
    required this.label,
    required this.item,
    this.icon = '',
    this.invertColor = false,
  });

  @override
  Widget build(BuildContext context) {
    final up = item.change > 0;
    final neutral = item.change == 0;
    Color arrowColor;
    if (neutral) {
      arrowColor = kTextMuted;
    } else if (up) {
      arrowColor = invertColor ? const Color(0xFFEF4444) : const Color(0xFF10B981);
    } else {
      arrowColor = invertColor ? const Color(0xFF10B981) : const Color(0xFFEF4444);
    }
    final arrow = neutral ? '→' : (up ? '↑' : '↓');
    final pct   = neutral ? 'no change' : '${item.change.abs()}%';

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(children: [
        Expanded(
          child: Text(label,
              style: const TextStyle(fontSize: 12, color: kText)),
        ),
        Text('${item.previous} → ${item.current}  ',
            style: const TextStyle(fontSize: 11, color: kTextMuted)),
        Text('$arrow $pct',
            style: TextStyle(fontSize: 12, color: arrowColor,
                fontWeight: FontWeight.bold)),
      ]),
    );
  }
}

class _MiniStat extends StatelessWidget {
  final String label, value, icon;
  final Color color;
  final IconData? matIcon;
  const _MiniStat(
      {required this.label, required this.value, required this.icon,
       required this.color, this.matIcon});

  @override
  Widget build(BuildContext context) {
    final bg = color.withValues(alpha: 0.08);
    return Expanded(
      child: Container(
        decoration: BoxDecoration(
          color: kBg2,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: kBorder),
        ),
        clipBehavior: Clip.hardEdge,
        child: Stack(children: [
          Positioned(top: 0, left: 0, right: 0,
              child: Container(height: 3, color: color)),
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 14, 8, 10),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(label,
                    style: const TextStyle(
                        color: kTextMuted, fontSize: 10,
                        fontWeight: FontWeight.w700, letterSpacing: 0.3),
                    overflow: TextOverflow.ellipsis),
                Container(
                  width: 24, height: 24,
                  decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(6)),
                  child: Center(child: matIcon != null
                      ? Icon(matIcon, size: 14, color: color)
                      : Text(icon, style: const TextStyle(fontSize: 12))),
                ),
              ]),
              const SizedBox(height: 6),
              Text(value,
                  style: TextStyle(
                      color: color, fontWeight: FontWeight.w800, fontSize: 15,
                      letterSpacing: -0.3),
                  overflow: TextOverflow.ellipsis),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _ChartContainer extends StatelessWidget {
  final String title;
  final Widget child;
  const _ChartContainer({required this.title, required this.child});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: kBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title.toUpperCase(),
            style: const TextStyle(
                fontSize: 10, color: kTextMuted, fontWeight: FontWeight.w800,
                letterSpacing: 0.7)),
        const SizedBox(height: 14),
        child,
      ]),
    );
  }
}

class _ActivityFreqChart extends StatelessWidget {
  final List<MapEntry<String, int>> entries;
  const _ActivityFreqChart({required this.entries});

  @override
  Widget build(BuildContext context) {
    final spots = entries
        .asMap()
        .entries
        .map((e) => FlSpot(e.key.toDouble(), e.value.value.toDouble()))
        .toList();
    final maxY = entries.map((e) => e.value.toDouble()).reduce((a, b) => a > b ? a : b);

    return SizedBox(
      height: 180,
      child: LineChart(LineChartData(
        gridData: FlGridData(
          show: true,
          getDrawingHorizontalLine: (_) => const FlLine(color: kBorder, strokeWidth: 1),
        ),
        titlesData: FlTitlesData(
          topTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
          rightTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
          leftTitles: const AxisTitles(
              sideTitles: SideTitles(showTitles: true, reservedSize: 32)),
          bottomTitles: AxisTitles(
            sideTitles: SideTitles(
              showTitles: true,
              reservedSize: 28,
              interval: 1,
              getTitlesWidget: (val, _) {
                if (val != val.roundToDouble()) return const SizedBox();
                final idx = val.toInt();
                if (idx < 0 || idx >= entries.length) return const SizedBox();
                final label = capitalize(entries[idx].key);
                return Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(label.length > 5 ? label.substring(0, 5) : label,
                      style: const TextStyle(fontSize: 8, color: kTextMuted)),
                );
              },
            ),
          ),
        ),
        borderData: FlBorderData(show: false),
        minY: 0,
        maxY: maxY + 1,
        lineBarsData: [
          LineChartBarData(
            spots: spots,
            isCurved: true,
            color: kPrimary,
            barWidth: 2,
            dotData: FlDotData(
              show: true,
              getDotPainter: (_, __, ___, ____) => FlDotCirclePainter(
                radius: 4,
                color: kPrimary,
                strokeWidth: 0,
              ),
            ),
            belowBarData: BarAreaData(
              show: true,
              color: kPrimary.withValues(alpha: 0.1),
            ),
          ),
        ],
      )),
    );
  }
}

class _ActivityDistBars extends StatelessWidget {
  final List<MapEntry<String, int>> entries;
  const _ActivityDistBars({required this.entries});

  @override
  Widget build(BuildContext context) {
    final total = entries.fold(0, (sum, e) => sum + e.value);
    return Column(
      children: entries.map((e) {
        final pct = total > 0 ? e.value / total : 0.0;
        final col = activityColor(e.key);
        return Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(children: [
            SizedBox(
              width: 72,
              child: Text(capitalize(e.key),
                  style: TextStyle(
                      fontSize: 11, color: col, fontWeight: FontWeight.w600)),
            ),
            Expanded(
              child: ClipRRect(
                borderRadius: BorderRadius.circular(4),
                child: LinearProgressIndicator(
                  value: pct,
                  minHeight: 10,
                  backgroundColor: kBorder,
                  valueColor: AlwaysStoppedAnimation(col),
                ),
              ),
            ),
            const SizedBox(width: 8),
            SizedBox(
              width: 40,
              child: Text('${(pct * 100).toInt()}% (${e.value})',
                  style: const TextStyle(fontSize: 10, color: kTextMuted)),
            ),
          ]),
        );
      }).toList(),
    );
  }
}

class _DailyTrendChart extends StatelessWidget {
  final List<DailyBreakdown> breakdown;
  const _DailyTrendChart({required this.breakdown});

  @override
  Widget build(BuildContext context) {
    final data = breakdown.where((d) => d.avgHeartRate != null).toList();
    if (data.isEmpty) return const SizedBox();

    final hrSpots = data
        .asMap()
        .entries
        .map((e) => FlSpot(e.key.toDouble(), e.value.avgHeartRate!))
        .toList();
    final tempSpots = data
        .asMap()
        .entries
        .where((e) => e.value.avgTemperature != null)
        .map((e) => FlSpot(e.key.toDouble(), e.value.avgTemperature!))
        .toList();

    return SizedBox(
      height: 180,
      child: LineChart(LineChartData(
        gridData: FlGridData(
          show: true,
          getDrawingHorizontalLine: (_) =>
              const FlLine(color: kBorder, strokeWidth: 1),
        ),
        titlesData: FlTitlesData(
          topTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
          rightTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
          leftTitles: const AxisTitles(
              sideTitles: SideTitles(showTitles: true, reservedSize: 36)),
          bottomTitles: AxisTitles(
            sideTitles: SideTitles(
              showTitles: true,
              reservedSize: 24,
              getTitlesWidget: (val, _) {
                final idx = val.toInt();
                if (idx < 0 || idx >= data.length) return const SizedBox();
                final date = data[idx].date.length >= 5 ? data[idx].date.substring(5) : data[idx].date;
                return Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(date, style: const TextStyle(fontSize: 9, color: kTextMuted)),
                );
              },
            ),
          ),
        ),
        borderData: FlBorderData(show: false),
        lineBarsData: [
          LineChartBarData(
            spots: hrSpots, isCurved: true,
            color: const Color(0xFFEF4444), barWidth: 2,
            dotData: const FlDotData(show: false),
            belowBarData: BarAreaData(show: true, color: const Color(0xFFEF4444).withValues(alpha: 0.07)),
          ),
          if (tempSpots.isNotEmpty)
            LineChartBarData(
              spots: tempSpots, isCurved: true,
              color: const Color(0xFFF59E0B), barWidth: 2,
              dotData: const FlDotData(show: false),
              belowBarData: BarAreaData(show: true, color: const Color(0xFFF59E0B).withValues(alpha: 0.07)),
            ),
        ],
      )),
    );
  }
}

class _DailyBreakdownTable extends StatelessWidget {
  final List<DailyBreakdown> breakdown;
  const _DailyBreakdownTable({required this.breakdown});

  static const _activities = ['sleeping', 'playing', 'eating', 'walking', 'grooming', 'idle'];
  static const _activityAbbr = {
    'sleeping': 'Sleep', 'playing': 'Play', 'eating': 'Eat',
    'walking': 'Walk', 'grooming': 'Groom', 'idle': 'Idle',
  };

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: DataTable(
        headingRowHeight: 32,
        dataRowMinHeight: 28,
        dataRowMaxHeight: 36,
        columnSpacing: 10,
        headingTextStyle:
            const TextStyle(fontSize: 10, color: kTextMuted, fontWeight: FontWeight.bold),
        dataTextStyle: const TextStyle(fontSize: 11),
        columns: [
          const DataColumn(label: Text('Date')),
          ..._activities.map((a) => DataColumn(
                label: Text(_activityAbbr[a] ?? capitalize(a),
                    style: TextStyle(color: activityColor(a))),
              )),
        ],
        rows: breakdown.map((d) {
          return DataRow(cells: [
            DataCell(Text(d.date,
                style: const TextStyle(color: kText, fontSize: 11, fontWeight: FontWeight.w500))),
            ..._activities.map((a) => DataCell(
                  Text('${d.activities[a] ?? '—'}',
                      style: TextStyle(
                          color: d.activities[a] != null
                              ? activityColor(a) : kBorder2,
                          fontSize: 11)),
                )),
          ]);
        }).toList(),
      ),
    );
  }
}

class _AlertSummarySection extends StatelessWidget {
  final Map<String, int> byType;
  final List<CatAlert> recentAlerts;
  const _AlertSummarySection(
      {required this.byType, required this.recentAlerts});

  @override
  Widget build(BuildContext context) {
    final knownTypes = byType.entries
        .where((e) => kAlertTypeLabels.containsKey(e.key))
        .toList();
    final knownAlerts = recentAlerts
        .where((a) => kAlertTypeLabels.containsKey(a.type))
        .toList();

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(
        spacing: 8, runSpacing: 8,
        children: knownTypes.map((e) {
          final color = alertColor(e.key == 'health_emergency' ? 'critical' : 'warning');
          return Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: color.withValues(alpha: 0.3)),
            ),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Text(kAlertTypeLabels[e.key]!,
                  style: TextStyle(color: color, fontSize: 12)),
              const SizedBox(width: 8),
              Text('${e.value}×',
                  style: TextStyle(
                      color: color, fontSize: 12, fontWeight: FontWeight.bold)),
            ]),
          );
        }).toList(),
      ),
      if (knownAlerts.isNotEmpty) ...[
        const SizedBox(height: 12),
        const Text('Recent alerts:',
            style: TextStyle(color: kTextMuted, fontSize: 11)),
        const SizedBox(height: 6),
        ...knownAlerts.map((a) => Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(children: [
                Expanded(
                  child: Text(kAlertTypeLabels[a.type]!,
                      style: TextStyle(
                          fontSize: 12,
                          color: a.resolved ? kTextMuted : kText)),
                ),
                Text(DateFormat('MMM d').format(a.createdAt),
                    style: const TextStyle(color: Color(0xFF6B7280), fontSize: 11)),
                if (a.resolved)
                  const Padding(
                    padding: EdgeInsets.only(left: 6),
                    child: Text('✓ resolved',
                        style: TextStyle(color: Color(0xFF10B981), fontSize: 10)),
                  ),
              ]),
            )),
      ],
    ]);
  }
}

// ============================================================
// LIVE CAMERAS TAB
// ============================================================

class LiveCamerasTab extends StatefulWidget {
  final VoidCallback? onNavigateToCameras;
  final AppState? appState;
  const LiveCamerasTab({super.key, this.onNavigateToCameras, this.appState});
  @override
  State<LiveCamerasTab> createState() => _LiveCamerasTabState();
}

class _LiveCamerasTabState extends State<LiveCamerasTab> {
  List<CameraDevice> _cameras = [];
  bool _loading = true;
  String? _error;
  Timer? _cameraRefreshTimer;

  @override
  void initState() {
    super.initState();
    _load();
    // Refresh cameras every 15 s so mapping changes (auto-assign, deletion)
    // are reflected without requiring a tab change.
    _cameraRefreshTimer = Timer.periodic(const Duration(seconds: 15), (_) => _loadSilent());
    widget.appState?.addListener(_onAppState);
  }

  @override
  void dispose() {
    _cameraRefreshTimer?.cancel();
    widget.appState?.removeListener(_onAppState);
    super.dispose();
  }

  void _onAppState() {
    // Refresh cameras when AppState notifies (e.g. mapping updated via WS)
    if (mounted) _loadSilent();
  }

  Future<void> _loadSilent() async {
    try {
      final r = await http.get(Uri.parse('$kApiBase/api/live-cameras'), headers: ApiService._headers);
      final list = jsonDecode(r.body) as List;
      final cams = list.map((j) => CameraDevice.fromJson(j as Map<String, dynamic>)).toList();
      if (mounted) setState(() { _cameras = cams; });
    } catch (_) {}
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final r = await http.get(Uri.parse('$kApiBase/api/live-cameras'), headers: ApiService._headers);
      final list = jsonDecode(r.body) as List;
      final cams = list.map((j) => CameraDevice.fromJson(j as Map<String, dynamic>)).toList();
      if (mounted) setState(() { _cameras = cams; _loading = false; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString(); _loading = false; });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.wifi_off, size: 48, color: kTextMuted),
          const SizedBox(height: 12),
          Text(_error!, style: const TextStyle(color: Color(0xFFEF4444)), textAlign: TextAlign.center),
          const SizedBox(height: 12),
          ElevatedButton(onPressed: _load, child: const Text('Retry')),
        ]),
      );
    }
    final ownCameras    = _cameras.where((c) => !c.isViewer).toList();
    final sharedCameras = _cameras.where((c) =>  c.isViewer).toList();

    Widget cameraGrid(List<CameraDevice> cams) => Column(
      children: cams.asMap().entries.map((e) => Padding(
        padding: EdgeInsets.only(bottom: e.key < cams.length - 1 ? 16 : 0),
        child: _LiveCameraCard(
          camera: cams[e.key], isViewer: cams[e.key].isViewer,
          allCats: widget.appState?.cats ?? [],
          latestData: widget.appState?.latest ?? {},
        ),
      )).toList(),
    );

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // Tab header
          Row(children: [
            const Icon(Icons.videocam_outlined, size: 20, color: kText),
            const SizedBox(width: 8),
            const Expanded(child: Text('Live Cameras', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 20, color: kText))),
            if (widget.onNavigateToCameras != null)
              OutlinedButton.icon(
                onPressed: widget.onNavigateToCameras,
                icon: const Icon(Icons.add, size: 14),
                label: const Text('Add Camera', style: TextStyle(fontSize: 13)),
                style: OutlinedButton.styleFrom(foregroundColor: kPrimary, side: const BorderSide(color: kBorder)),
              ),
          ]),
          const SizedBox(height: 16),

          if (_cameras.isEmpty)
            Center(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                const SizedBox(height: 60),
                const Icon(Icons.videocam_outlined, size: 52, color: kPrimary),
                const SizedBox(height: 12),
                const Text('No cameras yet.', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: kText)),
                const SizedBox(height: 6),
                if (widget.onNavigateToCameras != null)
                  TextButton(onPressed: widget.onNavigateToCameras, child: const Text('Go to Cameras tab to add one')),
              ]),
            )
          else ...[
            if (ownCameras.isNotEmpty) ...[
              if (sharedCameras.isNotEmpty)
                const Padding(
                  padding: EdgeInsets.only(bottom: 10),
                  child: Text('YOUR CAMERAS', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: kTextMuted, letterSpacing: 0.7)),
                ),
              cameraGrid(ownCameras),
            ],
            if (sharedCameras.isNotEmpty) ...[
              const SizedBox(height: 24),
              const Row(children: [
                Icon(Icons.people_outline, size: 12, color: kTextMuted),
                SizedBox(width: 6),
                Text('SHARED WITH ME', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: kTextMuted, letterSpacing: 0.7)),
              ]),
              const SizedBox(height: 10),
              cameraGrid(sharedCameras),
            ],
          ],
        ],
      ),
    );
  }
}

class _LiveCameraCard extends StatefulWidget {
  final CameraDevice camera;
  final bool isViewer;
  final List<Cat> allCats;
  final Map<String, MonitoringPoint> latestData;
  const _LiveCameraCard({
    required this.camera,
    this.isViewer = false,
    this.allCats = const [],
    this.latestData = const {},
  });
  @override
  State<_LiveCameraCard> createState() => _LiveCameraCardState();
}

class _LiveCameraCardState extends State<_LiveCameraCard> {
  Uint8List? _frame;
  bool _offline = false;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _startPolling();
  }

  void _startPolling() {
    _fetchFrame();
    _timer = Timer.periodic(const Duration(milliseconds: 100), (_) => _fetchFrame());
  }

  Future<void> _fetchFrame() async {
    try {
      // Use backend proxy snapshot — works for both owner and viewer (JWT auth via header)
      final url = '$kApiBase/api/live/${widget.camera.id}/snapshot';
      final r = await http.get(Uri.parse(url), headers: ApiService._headers)
          .timeout(const Duration(milliseconds: 800));
      if (r.statusCode == 200 && mounted) {
        setState(() { _frame = r.bodyBytes; _offline = false; });
      } else if (mounted) {
        setState(() => _offline = true);
      }
    } catch (_) {
      if (mounted) setState(() => _offline = true);
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: kBorder),
      ),
      clipBehavior: Clip.hardEdge,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        // Topbar
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
          child: Row(children: [
            const Icon(Icons.location_on_outlined, size: 14, color: kPrimary),
            const SizedBox(width: 6),
            Expanded(
              child: Text(widget.camera.name,
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: kPrimary),
                overflow: TextOverflow.ellipsis),
            ),
          ]),
        ),
        // Video area — 16:9 aspect ratio, full width
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
          child: AspectRatio(
            aspectRatio: 16 / 9,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: Stack(children: [
                Container(
                  color: const Color(0xFF111827),
                  width: double.infinity,
                  height: double.infinity,
                  child: _offline || _frame == null
                    ? Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                        Icon(Icons.videocam_off, size: 36, color: Colors.white.withValues(alpha: 0.25)),
                        const SizedBox(height: 8),
                        Text(
                          _frame == null && !_offline ? 'Connecting…' : 'Stream offline',
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.45), fontSize: 12, fontWeight: FontWeight.w500),
                        ),
                      ])
                    : Image.memory(_frame!, fit: BoxFit.cover,
                        width: double.infinity, height: double.infinity,
                        gaplessPlayback: true),
                ),
                // SHARED VIEW overlay (top-left)
                if (widget.isViewer)
                  Positioned(
                    top: 8, left: 8,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                      decoration: BoxDecoration(
                        color: const Color(0xD9D97706),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: const Text('SHARED VIEW',
                        style: TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700)),
                    ),
                  ),
                // LIVE/OFFLINE badge (top-right)
                Positioned(
                  top: 8, right: 8,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: Colors.black.withValues(alpha: 0.65),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Container(width: 7, height: 7,
                        decoration: BoxDecoration(
                          color: _offline ? kDanger : kSuccess,
                          shape: BoxShape.circle,
                        )),
                      const SizedBox(width: 5),
                      Text(_offline ? 'OFFLINE' : 'LIVE',
                        style: TextStyle(
                          color: _offline ? const Color(0xFFFF6B6B) : Colors.white,
                          fontSize: 10, fontWeight: FontWeight.w700, letterSpacing: 0.5)),
                    ]),
                  ),
                ),
              ]),
            ),
          ),
        ),
        // Cat status badges for mapped cats
        Builder(builder: (_) {
          final mappedCats = widget.allCats.where((cat) =>
            widget.camera.catMappings.any((m) {
              final id = m['catId'] is Map
                  ? (m['catId'] as Map)['_id']?.toString()
                  : m['catId']?.toString();
              return id == cat.id;
            })
          ).toList();
          if (mappedCats.isEmpty) return const SizedBox.shrink();
          return Container(
            padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
            decoration: const BoxDecoration(border: Border(top: BorderSide(color: kBorder))),
            child: Wrap(spacing: 6, runSpacing: 4, children: mappedCats.map((cat) {
              final pt = widget.latestData[cat.id];
              // Consider data stale if older than 5 minutes (cat genuinely not detected)
              final isRecent = pt != null &&
                  DateTime.now().difference(pt.timestamp).inSeconds < 300;
              final isLive = isRecent;
              final level = pt?.alertLevel ?? 'normal';
              final activity = isLive ? capitalize(pt.activity) : 'offline';
              final dotColor = !isLive ? kBorder2
                  : level == 'normal' ? kSuccess
                  : level == 'warning' ? kWarning : kDanger;
              return Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(20), border: Border.all(color: kBorder)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Container(width: 7, height: 7, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                  const SizedBox(width: 5),
                  Text(cat.name, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: kText)),
                  const SizedBox(width: 4),
                  Text(activity, style: const TextStyle(fontSize: 11, color: kTextMuted)),
                ]),
              );
            }).toList()),
          );
        }),
      ]),
    );
  }
}

// ============================================================
// CAMERAS TAB — Feature 1
// ============================================================

class CamerasTab extends StatefulWidget {
  final List<Cat> cats;
  const CamerasTab({super.key, required this.cats});
  @override
  State<CamerasTab> createState() => _CamerasTabState();
}

class _CamerasTabState extends State<CamerasTab> {
  List<CameraDevice> _cameras = [];
  bool _loading = true;
  String? _error;
  bool _showAddForm = false;
  bool _saving = false;

  final _nameCtrl = TextEditingController();
  final _sourceCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _loadCameras();
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _sourceCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadCameras() async {
    setState(() { _loading = true; _error = null; });
    try {
      final cams = await ApiService.fetchCameras();
      if (mounted) setState(() { _cameras = cams; _loading = false; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString(); _loading = false; });
    }
  }

  Future<void> _addCamera() async {
    if (_nameCtrl.text.trim().isEmpty) return;
    setState(() { _saving = true; _error = null; });
    try {
      final cam = await ApiService.createCamera({
        'name': _nameCtrl.text.trim(),
        'source': _sourceCtrl.text.trim(),
      });
      _nameCtrl.clear();
      _sourceCtrl.clear();
      if (mounted) {
        setState(() {
          _cameras = [cam, ..._cameras];
          _saving = false;
          _showAddForm = false;
        });
      }
    } catch (e) {
      if (mounted) setState(() { _error = e.toString(); _saving = false; });
    }
  }

  Future<void> _deleteCamera(String id) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        backgroundColor: kBg2,
        title: const Text('Delete Camera?'),
        content: const Text('This will remove the camera and all its mappings.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFFEF4444)),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ApiService.deleteCamera(id);
      if (mounted) setState(() => _cameras = _cameras.where((c) => c.id != id).toList());
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e', error: true);
    }
  }

  void _openMappings(CameraDevice cam) {
    showDialog(
      context: context,
      builder: (_) => _TrackMappingsDialog(
        camera: cam,
        cats: widget.cats,
        onUpdated: (updated) {
          setState(() {
            _cameras = _cameras.map((c) => c.id == updated.id ? updated : c).toList();
          });
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _loadCameras,
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  // Tab header — matches React .tab-header
                  Row(children: [
                    const Expanded(
                      child: Text('Cameras', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: kText, letterSpacing: -0.3)),
                    ),
                    ElevatedButton.icon(
                      onPressed: () => setState(() => _showAddForm = !_showAddForm),
                      icon: Icon(_showAddForm ? Icons.close : Icons.add, size: 14),
                      label: Text(_showAddForm ? 'Cancel' : 'Add Camera', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: kPrimary,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                        elevation: 2,
                      ),
                    ),
                  ]),
                  const SizedBox(height: 6),
                  const Divider(color: kBorder),
                  const SizedBox(height: 16),

                  // Error
                  if (_error != null) ...[
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFEF4444).withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFEF4444).withValues(alpha: 0.3)),
                      ),
                      child: Text('⚠️ $_error',
                          style: const TextStyle(color: Color(0xFFEF4444), fontSize: 12)),
                    ),
                    const SizedBox(height: 12),
                  ],

                  // Add form
                  if (_showAddForm) ...[
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: kBg2,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: kPrimary.withValues(alpha: 0.4)),
                      ),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        const Text('Add Camera',
                            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
                        const SizedBox(height: 12),
                        TextField(
                          controller: _nameCtrl,
                          style: const TextStyle(fontSize: 14),
                          decoration: _inputDeco('Camera Name *'),
                        ),
                        const SizedBox(height: 10),
                        TextField(
                          controller: _sourceCtrl,
                          style: const TextStyle(fontSize: 14),
                          decoration: _inputDeco('RTSP URL *'),
                        ),
                        const SizedBox(height: 6),
                        const Text('e.g. rtsp://username:password@192.168.1.x:554/stream1',
                            style: TextStyle(color: kTextMuted, fontSize: 11)),
                        const SizedBox(height: 12),
                        SizedBox(
                          width: double.infinity,
                          child: ElevatedButton(
                            onPressed: _saving ? null : _addCamera,
                            style: ElevatedButton.styleFrom(
                              backgroundColor: kPrimary,
                              foregroundColor: Colors.white,
                            ),
                            child: _saving
                                ? const SizedBox(width: 16, height: 16,
                                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                                : const Text('Add Camera'),
                          ),
                        ),
                      ]),
                    ),
                    const SizedBox(height: 16),
                  ],

                  // Camera list
                  if (_cameras.isEmpty && !_showAddForm)
                    const Center(
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        SizedBox(height: 40),
                        Text('📷', style: TextStyle(fontSize: 48)),
                        SizedBox(height: 12),
                        Text('No cameras added yet',
                            style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                        SizedBox(height: 4),
                        Text('Tap + to add a camera for multi-cat tracking',
                            style: TextStyle(color: kTextMuted)),
                      ]),
                    )
                  else
                    ...(_cameras.map((cam) => _CameraCard(
                          camera: cam,
                          onDelete: () => _deleteCamera(cam.id),
                          onMappings: () => _openMappings(cam),
                          onEdit: (updated) => setState(() {
                            _cameras = _cameras.map((c) => c.id == updated.id ? updated : c).toList();
                          }),
                        ))),
                ],
              ),
            ),
    );
  }

  InputDecoration _inputDeco(String label) => InputDecoration(
        labelText: label,
        filled: true,
        fillColor: kBg3,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: kBorder),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: kBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: kPrimary),
        ),
        labelStyle: const TextStyle(color: kTextMuted),
      );
}

class _CameraCard extends StatelessWidget {
  final CameraDevice camera;
  final VoidCallback onDelete;
  final VoidCallback onMappings;
  final void Function(CameraDevice) onEdit;
  const _CameraCard({required this.camera, required this.onDelete, required this.onMappings, required this.onEdit});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: kBg2,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: kBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.videocam_outlined, size: 20, color: kPrimary),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(camera.name,
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                  overflow: TextOverflow.ellipsis,
                  maxLines: 1),
              const SizedBox(height: 2),
              Text(camera.source,
                  style: const TextStyle(color: kTextMuted, fontSize: 11, fontFamily: 'monospace'),
                  overflow: TextOverflow.ellipsis,
                  maxLines: 1),
            ]),
          ),
          OutlinedButton.icon(
            onPressed: onMappings,
            icon: const Icon(Icons.map_outlined, size: 14),
            label: Text('Mappings (${camera.catMappings.length})',
                style: const TextStyle(fontSize: 11)),
            style: OutlinedButton.styleFrom(
              foregroundColor: kPrimary,
              side: const BorderSide(color: kPrimary),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            ),
          ),
          const SizedBox(width: 4),
          IconButton(
            icon: const Icon(Icons.edit_outlined, color: kPrimary, size: 18),
            onPressed: () => showDialog(
              context: context,
              builder: (_) => _EditCameraDialog(camera: camera, onUpdated: onEdit),
            ),
            tooltip: 'Edit camera',
          ),
          IconButton(
            icon: const Icon(Icons.delete_outline, color: Color(0xFFEF4444), size: 18),
            onPressed: onDelete,
            tooltip: 'Delete camera',
          ),
        ]),
        if (camera.catMappings.isNotEmpty) ...[
          const SizedBox(height: 8),
          const Divider(color: kBorder, height: 1),
          const SizedBox(height: 8),
          const Text('Track Mappings',
              style: TextStyle(color: kTextMuted, fontSize: 11)),
          const SizedBox(height: 4),
          Wrap(
            spacing: 6, runSpacing: 4,
            children: camera.catMappings.map((m) {
              final trackId = m['trackId']?.toString() ?? '?';
              final catId = m['catId'];
              final catIdStr = catId is Map ? catId['_id']?.toString() : catId?.toString();
              return Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: kPrimary.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: kPrimary.withValues(alpha: 0.3)),
                ),
                child: Text('Track $trackId → ${catIdStr ?? '?'}',
                    style: const TextStyle(color: kPrimary, fontSize: 10)),
              );
            }).toList(),
          ),
        ],
      ]),
    );
  }
}

// ============================================================
// EDIT CAMERA DIALOG
// ============================================================

class _EditCameraDialog extends StatefulWidget {
  final CameraDevice camera;
  final void Function(CameraDevice) onUpdated;
  const _EditCameraDialog({required this.camera, required this.onUpdated});
  @override
  State<_EditCameraDialog> createState() => _EditCameraDialogState();
}

class _EditCameraDialogState extends State<_EditCameraDialog> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _sourceCtrl;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _nameCtrl = TextEditingController(text: widget.camera.name);
    _sourceCtrl = TextEditingController(text: widget.camera.source);
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _sourceCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_nameCtrl.text.trim().isEmpty) return;
    setState(() { _saving = true; _error = null; });
    try {
      final cam = await ApiService.updateCamera(widget.camera.id, {
        'name': _nameCtrl.text.trim(),
        'source': _sourceCtrl.text.trim(),
      });
      widget.onUpdated(cam);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() { _error = e.toString().replaceFirst('Exception: ', ''); _saving = false; });
    }
  }

  InputDecoration _deco(String label) => InputDecoration(
    labelText: label,
    filled: true,
    fillColor: kBg3,
    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: kBorder)),
    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: kBorder)),
    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: const BorderSide(color: kPrimary)),
    labelStyle: const TextStyle(color: kTextMuted),
  );

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: kBg2,
      title: const Text('Edit Camera', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: _nameCtrl, decoration: _deco('Camera Name *'), style: const TextStyle(fontSize: 14)),
        const SizedBox(height: 12),
        TextField(controller: _sourceCtrl, decoration: _deco('RTSP URL *'), style: const TextStyle(fontSize: 14)),
        const SizedBox(height: 6),
        const Text('e.g. rtsp://username:password@192.168.1.x:554/stream1',
            style: TextStyle(color: kTextMuted, fontSize: 11)),
        if (_error != null) ...[
          const SizedBox(height: 10),
          Text('⚠️ $_error', style: const TextStyle(color: Color(0xFFEF4444), fontSize: 12)),
        ],
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: _saving ? null : _save,
          style: ElevatedButton.styleFrom(backgroundColor: kPrimary, foregroundColor: Colors.white),
          child: _saving
              ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Text('Save'),
        ),
      ],
    );
  }
}

// ============================================================
// SETTINGS TAB
// ============================================================

class SettingsTab extends StatefulWidget {
  final void Function(Map<String, dynamic> updatedUser) onProfileUpdate;
  final AppState state;
  const SettingsTab({super.key, required this.onProfileUpdate, required this.state});
  @override
  State<SettingsTab> createState() => _SettingsTabState();
}

class _SettingsTabState extends State<SettingsTab> {
  // Account
  final _usernameCtrl    = TextEditingController();
  final _emailCtrl       = TextEditingController();
  final _currentPassCtrl = TextEditingController();
  final _newPassCtrl     = TextEditingController();
  final _confirmPassCtrl = TextEditingController();
  bool _saving = false;
  String? _error;
  String? _success;

  // Notifications
  bool   _notifEnabled    = false;
  final  _notifEmailCtrl  = TextEditingController();
  bool   _notifSaving     = false;
  bool   _testSending     = false;

  // Sharing
  List<Map<String, dynamic>> _shares = [];
  bool   _sharesLoading   = true;
  final  _acceptTokenCtrl = TextEditingController();

  // SMTP
  final _smtpPassCtrl = TextEditingController();
  bool  _showSmtpPass = false;

  // Share generation
  String? _selectedShareCatId;
  final   _shareViewerEmailCtrl = TextEditingController();
  String  _generatedToken = '';
  bool    _shareCreating  = false;
  bool    _tokenCopied    = false;

  @override
  void initState() {
    super.initState();
    final user = AuthService.user ?? {};
    _usernameCtrl.text   = user['username'] ?? '';
    _emailCtrl.text      = user['email'] ?? '';
    _notifEnabled        = user['emailNotifications'] == true;
    _notifEmailCtrl.text = user['notificationEmail'] ?? '';
    _loadShares();
  }

  @override
  void dispose() {
    _usernameCtrl.dispose(); _emailCtrl.dispose();
    _currentPassCtrl.dispose(); _newPassCtrl.dispose(); _confirmPassCtrl.dispose();
    _notifEmailCtrl.dispose(); _acceptTokenCtrl.dispose();
    _smtpPassCtrl.dispose(); _shareViewerEmailCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadShares() async {
    try {
      final r = await http.get(Uri.parse('$kApiBase/api/share'), headers: ApiService._headers);
      final list = jsonDecode(r.body) as List;
      if (mounted) setState(() { _shares = list.map((e) => Map<String, dynamic>.from(e as Map)).toList(); _sharesLoading = false; });
    } catch (_) { if (mounted) setState(() => _sharesLoading = false); }
  }

  Future<void> _saveProfile() async {
    setState(() { _error = null; _success = null; });
    if (_newPassCtrl.text.isNotEmpty && _newPassCtrl.text != _confirmPassCtrl.text) {
      setState(() => _error = 'New passwords do not match'); return;
    }
    setState(() => _saving = true);
    try {
      final result = await ApiService.updateProfile(
        username: _usernameCtrl.text.trim(), email: _emailCtrl.text.trim(),
        currentPassword: _currentPassCtrl.text.isNotEmpty ? _currentPassCtrl.text : null,
        newPassword: _newPassCtrl.text.isNotEmpty ? _newPassCtrl.text : null,
      );
      final user = result['user'] as Map<String, dynamic>;
      await AuthService.updateSession(result['token'] as String, user);
      widget.onProfileUpdate(user);
      _currentPassCtrl.clear(); _newPassCtrl.clear(); _confirmPassCtrl.clear();
      if (mounted) setState(() { _success = 'Profile updated'; _saving = false; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString().replaceFirst('Exception: ', ''); _saving = false; });
    }
  }

  Future<void> _saveNotifications() async {
    setState(() => _notifSaving = true);
    try {
      await http.put(Uri.parse('$kApiBase/api/auth/notifications'),
        headers: ApiService._headers,
        body: jsonEncode({
          'emailNotifications': _notifEnabled,
          'notificationEmail': _notifEmailCtrl.text.trim(),
          if (_smtpPassCtrl.text.trim().isNotEmpty) 'smtpPass': _smtpPassCtrl.text.trim(),
        }),
      );
      if (mounted) showSnack(context, 'Notification settings saved');
    } catch (e) { if (mounted) showSnack(context, e.toString(), error: true); }
    finally { if (mounted) setState(() => _notifSaving = false); }
  }

  Future<void> _sendTestEmail() async {
    setState(() => _testSending = true);
    try {
      final r = await http.post(Uri.parse('$kApiBase/api/auth/notifications/test'), headers: ApiService._headers);
      final body = jsonDecode(r.body) as Map<String, dynamic>;
      if (r.statusCode >= 400) throw Exception(body['error'] ?? 'Failed');
      if (mounted) showSnack(context, body['message'] as String? ?? 'Test email sent');
    } catch (e) { if (mounted) showSnack(context, e.toString().replaceFirst('Exception: ', ''), error: true); }
    finally { if (mounted) setState(() => _testSending = false); }
  }

  Future<void> _acceptShare() async {
    final token = _acceptTokenCtrl.text.trim();
    if (token.isEmpty) return;
    try {
      final r = await http.post(Uri.parse('$kApiBase/api/share/accept'),
        headers: ApiService._headers, body: jsonEncode({'token': token}));
      final body = jsonDecode(r.body) as Map<String, dynamic>;
      if (r.statusCode >= 400) throw Exception(body['error'] ?? 'Failed');
      _acceptTokenCtrl.clear();
      if (mounted) showSnack(context, 'Access granted! Restart to see the shared cat.');
    } catch (e) { if (mounted) showSnack(context, e.toString().replaceFirst('Exception: ', ''), error: true); }
  }

  Future<void> _revokeShare(String shareId) async {
    try {
      await http.delete(Uri.parse('$kApiBase/api/share/$shareId'), headers: ApiService._headers);
      if (mounted) setState(() => _shares.removeWhere((s) => s['_id'] == shareId));
      if (mounted) showSnack(context, 'Share revoked');
    } catch (e) { if (mounted) showSnack(context, e.toString(), error: true); }
  }

  Future<void> _createShare() async {
    if (_selectedShareCatId == null) return;
    setState(() => _shareCreating = true);
    try {
      final r = await http.post(Uri.parse('$kApiBase/api/share'),
        headers: ApiService._headers,
        body: jsonEncode({
          'catId': _selectedShareCatId,
          'viewerEmail': _shareViewerEmailCtrl.text.trim(),
        }));
      final body = jsonDecode(r.body) as Map<String, dynamic>;
      if (r.statusCode >= 400) throw Exception(body['error'] ?? 'Failed');
      if (mounted) {
        setState(() {
          _generatedToken = body['token'] as String? ?? '';
          _shareCreating = false;
        });
      }
      _loadShares();
    } catch (e) {
      if (mounted) {
        showSnack(context, e.toString().replaceFirst('Exception: ', ''), error: true);
        setState(() => _shareCreating = false);
      }
    }
  }

  Widget _card(String title, List<Widget> children) => Container(
    margin: const EdgeInsets.only(bottom: 16),
    padding: const EdgeInsets.all(20),
    decoration: BoxDecoration(color: kBg2, borderRadius: BorderRadius.circular(14), border: Border.all(color: kBorder)),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: kPrimary)),
      const SizedBox(height: 16),
      ...children,
    ]),
  );

  @override
  Widget build(BuildContext context) {
    final user = AuthService.user ?? {};
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text('Settings', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 20, color: kText)),
        const SizedBox(height: 16),

        // ── Profile Avatar ──
        Container(
          margin: const EdgeInsets.only(bottom: 16),
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(color: kBg2, borderRadius: BorderRadius.circular(14), border: Border.all(color: kBorder)),
          child: Row(children: [
            CircleAvatar(radius: 28, backgroundColor: kPrimary,
              child: Text((user['username'] as String? ?? 'U')[0].toUpperCase(),
                  style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: Colors.white))),
            const SizedBox(width: 16),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(user['username'] ?? '', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16, color: kText), overflow: TextOverflow.ellipsis),
              Text(user['email'] ?? '', style: const TextStyle(color: kTextMuted, fontSize: 13), overflow: TextOverflow.ellipsis),
            ])),
            Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
              decoration: BoxDecoration(color: kSuccess.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(20)),
              child: const Text('Active', style: TextStyle(color: kSuccess, fontSize: 11, fontWeight: FontWeight.w700))),
          ]),
        ),

        // ── Account Details ──
        _card('Account Details', [
          TextField(controller: _usernameCtrl, decoration: const InputDecoration(labelText: 'Username'), style: const TextStyle(fontSize: 14, color: kText)),
          const SizedBox(height: 12),
          TextField(controller: _emailCtrl, decoration: const InputDecoration(labelText: 'Email'), keyboardType: TextInputType.emailAddress, style: const TextStyle(fontSize: 14, color: kText)),
          const SizedBox(height: 16),
          const Divider(color: kBorder),
          const SizedBox(height: 12),
          const Text('Change Password', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: kTextMuted)),
          const SizedBox(height: 4),
          const Text('Leave blank to keep current', style: TextStyle(color: kTextMuted, fontSize: 11)),
          const SizedBox(height: 12),
          TextField(controller: _currentPassCtrl, decoration: const InputDecoration(labelText: 'Current Password'), obscureText: true, style: const TextStyle(fontSize: 14, color: kText)),
          const SizedBox(height: 10),
          TextField(controller: _newPassCtrl, decoration: const InputDecoration(labelText: 'New Password', hintText: 'Min 6 characters'), obscureText: true, style: const TextStyle(fontSize: 14, color: kText)),
          const SizedBox(height: 10),
          TextField(controller: _confirmPassCtrl, decoration: const InputDecoration(labelText: 'Confirm New Password'), obscureText: true, style: const TextStyle(fontSize: 14, color: kText)),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Container(padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: kDanger.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8), border: Border.all(color: kDanger.withValues(alpha: 0.2))),
              child: Row(children: [const Icon(Icons.error_outline, size: 14, color: kDanger), const SizedBox(width: 8), Expanded(child: Text(_error!, style: const TextStyle(color: kDanger, fontSize: 12)))])),
          ],
          if (_success != null) ...[
            const SizedBox(height: 12),
            Container(padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: kSuccess.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
              child: Row(children: [const Icon(Icons.check_circle_outline, size: 14, color: kSuccess), const SizedBox(width: 8), Text(_success!, style: const TextStyle(color: kSuccess, fontSize: 12))])),
          ],
          const SizedBox(height: 16),
          SizedBox(width: double.infinity,
            child: ElevatedButton(onPressed: _saving ? null : _saveProfile,
              child: _saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : const Text('Save Changes', style: TextStyle(fontWeight: FontWeight.bold)))),
        ]),

        // ── Email Notifications ──
        _card('Email Notifications', [
          // Toggle row
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(10), border: Border.all(color: kBorder)),
            child: Row(children: [
              const Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Alert Emails', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13, color: kText)),
                SizedBox(height: 2),
                Text('Receive an email when a medium or high severity alert fires', style: TextStyle(color: kTextMuted, fontSize: 12)),
              ])),
              Switch(value: _notifEnabled, onChanged: (v) => setState(() => _notifEnabled = v), activeThumbColor: kPrimary, activeTrackColor: kPrimary.withValues(alpha: 0.3)),
            ]),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _notifEmailCtrl,
            decoration: InputDecoration(labelText: 'Send Alerts To', hintText: user['email'] ?? '', helperText: 'Leave blank to use account email'),
            keyboardType: TextInputType.emailAddress,
            style: const TextStyle(fontSize: 14, color: kText),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _smtpPassCtrl,
            obscureText: !_showSmtpPass,
            decoration: InputDecoration(
              labelText: 'Gmail App Password',
              hintText: 'xxxx xxxx xxxx xxxx',
              suffixIcon: IconButton(
                icon: Icon(_showSmtpPass ? Icons.visibility : Icons.visibility_off, size: 18, color: kTextMuted),
                onPressed: () => setState(() => _showSmtpPass = !_showSmtpPass),
              ),
            ),
            style: const TextStyle(fontSize: 14, color: kText),
          ),
          const SizedBox(height: 12),
          // Tutorial box
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: kPrimary.withValues(alpha: 0.04),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: kPrimary.withValues(alpha: 0.12)),
            ),
            child: const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.lightbulb_outline, size: 13, color: kPrimary),
                SizedBox(width: 6),
                Text('How to get a Gmail App Password', style: TextStyle(fontWeight: FontWeight.w700, color: kPrimary, fontSize: 12)),
              ]),
              SizedBox(height: 8),
              Text('1. Go to Google Account → Security', style: TextStyle(color: kTextMuted, fontSize: 11, height: 1.8)),
              Text('2. Enable 2-Step Verification (required)', style: TextStyle(color: kTextMuted, fontSize: 11, height: 1.8)),
              Text('3. Search for "App passwords" in Google Account', style: TextStyle(color: kTextMuted, fontSize: 11, height: 1.8)),
              Text('4. Create one named CatMon', style: TextStyle(color: kTextMuted, fontSize: 11, height: 1.8)),
              Text('5. Copy the 16-character password and paste above', style: TextStyle(color: kTextMuted, fontSize: 11, height: 1.8)),
            ]),
          ),
          const SizedBox(height: 14),
          Row(children: [
            Expanded(child: ElevatedButton(
              onPressed: _notifSaving ? null : _saveNotifications,
              child: _notifSaving
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('Save'),
            )),
            const SizedBox(width: 10),
            Expanded(child: OutlinedButton(
              onPressed: _notifEnabled && !_testSending ? _sendTestEmail : null,
              style: OutlinedButton.styleFrom(foregroundColor: kPrimary, side: const BorderSide(color: kPrimary)),
              child: _testSending
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: kPrimary))
                  : const Text('Send Test Email'),
            )),
          ]),
        ]),

        // ── Cat Sharing ──
        _card('Cat Sharing', [
          // Accept token
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(10), border: Border.all(color: kBorder)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Accept A Share Token', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13, color: kText)),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(child: TextField(
                  controller: _acceptTokenCtrl,
                  decoration: const InputDecoration(hintText: 'Paste share token here…'),
                  style: const TextStyle(fontSize: 13, color: kText),
                )),
                const SizedBox(width: 8),
                ElevatedButton(onPressed: _acceptShare, child: const Text('Accept')),
              ]),
            ]),
          ),
          const SizedBox(height: 16),

          // Share generation
          Builder(builder: (_) {
            final ownCats = widget.state.cats.where((c) => !c.isViewer).toList();
            if (ownCats.isEmpty) return const SizedBox.shrink();
            return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              // Cat dropdown
              const Text('SHARE ONE OF YOUR CATS', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: kTextMuted, letterSpacing: 0.6)),
              const SizedBox(height: 7),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(10), border: Border.all(color: kBorder)),
                child: DropdownButtonHideUnderline(
                  child: DropdownButton<String>(
                    value: _selectedShareCatId,
                    isExpanded: true,
                    hint: const Text('— Select A Cat —', style: TextStyle(fontSize: 13, color: kTextMuted)),
                    dropdownColor: kBg2,
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: kText),
                    items: ownCats.map((c) => DropdownMenuItem(value: c.id, child: Text(c.name))).toList(),
                    onChanged: (v) => setState(() { _selectedShareCatId = v; _generatedToken = ''; }),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              // Viewer email
              const Text("VIEWER'S EMAIL", style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: kTextMuted, letterSpacing: 0.6)),
              const SizedBox(height: 7),
              TextField(
                controller: _shareViewerEmailCtrl,
                decoration: const InputDecoration(hintText: 'family@example.com (optional)'),
                keyboardType: TextInputType.emailAddress,
                style: const TextStyle(fontSize: 13, color: kText),
              ),
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton.icon(
                  onPressed: _selectedShareCatId == null || _shareCreating ? null : _createShare,
                  icon: _shareCreating
                      ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.add, size: 16),
                  label: Text(_shareCreating ? 'Creating…' : 'Generate Share Token'),
                ),
              ),
              if (_generatedToken.isNotEmpty) ...[
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: kSuccess.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: kSuccess.withValues(alpha: 0.2)),
                  ),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Row(children: [
                      Icon(Icons.check_circle_outline, size: 13, color: kSuccess),
                      SizedBox(width: 6),
                      Text('Share Token Created', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: kSuccess)),
                    ]),
                    const SizedBox(height: 8),
                    Row(children: [
                      Expanded(child: Text(_generatedToken, style: const TextStyle(fontSize: 12, color: kText, fontFamily: 'monospace'))),
                      const SizedBox(width: 8),
                      OutlinedButton.icon(
                        onPressed: () async {
                          await Clipboard.setData(ClipboardData(text: _generatedToken));
                          setState(() => _tokenCopied = true);
                          await Future.delayed(const Duration(milliseconds: 1500));
                          if (mounted) setState(() => _tokenCopied = false);
                        },
                        icon: Icon(_tokenCopied ? Icons.check : Icons.copy, size: 13),
                        label: Text(_tokenCopied ? 'Copied' : 'Copy', style: const TextStyle(fontSize: 11)),
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          foregroundColor: kPrimary,
                          side: const BorderSide(color: kBorder),
                        ),
                      ),
                    ]),
                    const SizedBox(height: 6),
                    const Text('Send this token to the viewer. They paste it under "Accept A Share Token" in their Settings.', style: TextStyle(fontSize: 11, color: kTextMuted)),
                  ]),
                ),
              ],
              const SizedBox(height: 16),
            ]);
          }),

          // Active shares
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            const Text('ACTIVE SHARES', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: kTextMuted, letterSpacing: 0.6)),
            TextButton.icon(onPressed: _loadShares, icon: const Icon(Icons.refresh, size: 14), label: const Text('Refresh', style: TextStyle(fontSize: 12))),
          ]),
          const SizedBox(height: 8),
          if (_sharesLoading)
            const Center(child: CircularProgressIndicator(color: kPrimary))
          else if (_shares.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(8)),
              child: const Text('No shares yet.', style: TextStyle(color: kTextMuted, fontSize: 13, fontStyle: FontStyle.italic)),
            )
          else ..._shares.map((s) {
            final catName  = (s['catId'] as Map<String, dynamic>?)?['name'] ?? '—';
            final viewer   = (s['viewerUserId'] as Map<String, dynamic>?)?['username'] ?? s['viewerEmail'] ?? 'Pending';
            final accepted = s['accepted'] == true;
            return Container(
              margin: const EdgeInsets.only(bottom: 6),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(color: kBg3, borderRadius: BorderRadius.circular(8), border: Border.all(color: kBorder)),
              child: Row(children: [
                const Icon(Icons.pets, size: 13, color: kPrimary),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(catName,
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: kText),
                      overflow: TextOverflow.ellipsis),
                    Text('→ $viewer',
                      style: const TextStyle(color: kTextMuted, fontSize: 11),
                      overflow: TextOverflow.ellipsis),
                  ]),
                ),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: accepted ? kSuccess.withValues(alpha: 0.1) : kWarning.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(color: accepted ? kSuccess.withValues(alpha: 0.3) : kWarning.withValues(alpha: 0.3)),
                  ),
                  child: Text(accepted ? 'Active' : 'Pending',
                    style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: accepted ? kSuccess : kWarning)),
                ),
                IconButton(
                  icon: const Icon(Icons.close, size: 16, color: kTextMuted),
                  onPressed: () => _revokeShare(s['_id'] as String),
                  tooltip: 'Revoke',
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                ),
              ]),
            );
          }),
        ]),

        // ── Account Info ──
        _card('Account Info', [
          _infoRow('Username', user['username'] ?? '—'),
          _infoRow('Email', user['email'] ?? '—'),
          _infoRow('Account ID', user['id']?.toString() ?? '—', mono: true),
        ]),
        const SizedBox(height: 32),
      ],
    );
  }

  Widget _infoRow(String label, String value, {bool mono = false}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: Row(children: [
      Text(label, style: const TextStyle(color: kTextMuted, fontSize: 13)),
      const Spacer(),
      Text(value, style: TextStyle(fontSize: mono ? 11 : 13, fontWeight: FontWeight.w600, color: mono ? kPrimary : kText, fontFamily: mono ? 'monospace' : null)),
    ]),
  );
}

// ============================================================
// ASSIGN TRACK QUICK-PICK SHEET
// ============================================================

class _AssignTrackSheet extends StatefulWidget {
  final String cameraId;
  final String cameraName;
  final int trackId;
  final List<Cat> cats;
  const _AssignTrackSheet({
    required this.cameraId,
    required this.cameraName,
    required this.trackId,
    required this.cats,
  });
  @override
  State<_AssignTrackSheet> createState() => _AssignTrackSheetState();
}

class _AssignTrackSheetState extends State<_AssignTrackSheet> {
  bool _saving = false;
  String? _error;

  Future<void> _assign(Cat cat) async {
    setState(() { _saving = true; _error = null; });
    try {
      final cameras = await ApiService.fetchCameras();
      final camera = cameras.firstWhere((c) => c.id == widget.cameraId);
      final alreadyMapped = camera.catMappings.any((m) {
        final t = m['trackId'];
        return (t is int ? t : int.tryParse(t.toString())) == widget.trackId;
      });
      final updated = alreadyMapped
          ? camera.catMappings.map((m) {
              final t = m['trackId'];
              final tInt = t is int ? t : int.tryParse(t.toString());
              if (tInt == widget.trackId) {
                return {'trackId': widget.trackId, 'catId': cat.id};
              }
              return {
                'trackId': m['trackId'],
                'catId': m['catId'] is Map ? (m['catId'] as Map)['_id'] : m['catId'],
              };
            }).toList()
          : [
              ...camera.catMappings.map((m) => {
                'trackId': m['trackId'],
                'catId': m['catId'] is Map ? (m['catId'] as Map)['_id'] : m['catId'],
              }),
              {'trackId': widget.trackId, 'catId': cat.id},
            ];
      await ApiService.updateCamera(widget.cameraId, {'catMappings': updated});
      if (!mounted) return;
      Navigator.pop(context);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        duration: const Duration(seconds: 4),
        backgroundColor: const Color(0xFF10B981),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        content: Text(
          'Track ${widget.trackId} on "${widget.cameraName}" assigned to ${cat.name}.',
          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 13),
        ),
      ));
    } catch (e) {
      if (mounted) setState(() { _saving = false; _error = e.toString(); });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Text('🐱', style: TextStyle(fontSize: 20)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Assign Track ${widget.trackId} on "${widget.cameraName}"',
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
            ),
          ),
        ]),
        const SizedBox(height: 4),
        const Text('Which cat is this?',
            style: TextStyle(color: kTextMuted, fontSize: 13)),
        if (_error != null) ...[
          const SizedBox(height: 8),
          Text('⚠️ $_error', style: const TextStyle(color: Color(0xFFEF4444), fontSize: 12)),
        ],
        const SizedBox(height: 16),
        if (_saving)
          const Center(child: CircularProgressIndicator())
        else
          ...widget.cats.map((cat) => Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: () => _assign(cat),
                style: ElevatedButton.styleFrom(
                  backgroundColor: kPrimary,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                ),
                child: Text(cat.name, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
              ),
            ),
          )),
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel', style: TextStyle(color: kTextMuted)),
        ),
      ]),
    );
  }
}

// ============================================================
// TRACK MAPPINGS DIALOG — Feature 2
// ============================================================

class _TrackMappingsDialog extends StatefulWidget {
  final CameraDevice camera;
  final List<Cat> cats;
  final void Function(CameraDevice) onUpdated;
  const _TrackMappingsDialog({
    required this.camera,
    required this.cats,
    required this.onUpdated,
  });
  @override
  State<_TrackMappingsDialog> createState() => _TrackMappingsDialogState();
}

class _TrackMappingsDialogState extends State<_TrackMappingsDialog> {
  late List<Map<String, dynamic>> _mappings;
  bool _saving = false;
  String? _error;
  final _trackCtrl = TextEditingController();
  String? _selectedCatId;

  @override
  void initState() {
    super.initState();
    _mappings = List<Map<String, dynamic>>.from(widget.camera.catMappings);
  }

  @override
  void dispose() {
    _trackCtrl.dispose();
    super.dispose();
  }

  Future<void> _saveMappings(List<Map<String, dynamic>> updated) async {
    setState(() { _saving = true; _error = null; });
    try {
      final cam = await ApiService.updateCamera(widget.camera.id, {
        'catMappings': updated.map((m) => {
          'trackId': m['trackId'],
          'catId': m['catId'] is Map ? (m['catId'] as Map)['_id'] : m['catId'],
        }).toList(),
      });
      widget.onUpdated(cam);
      if (mounted) setState(() { _mappings = cam.catMappings; _saving = false; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString(); _saving = false; });
    }
  }

  void _addMapping() {
    final trackIdStr = _trackCtrl.text.trim();
    final trackId = int.tryParse(trackIdStr);
    if (trackId == null || _selectedCatId == null) return;
    if (_mappings.any((m) {
      final t = m['trackId'];
      return (t is int ? t : int.tryParse(t.toString())) == trackId;
    })) {
      setState(() => _error = 'Track $trackId is already mapped on this camera.');
      return;
    }
    final updated = [
      ..._mappings,
      {'trackId': trackId, 'catId': _selectedCatId},
    ];
    _trackCtrl.clear();
    setState(() => _selectedCatId = null);
    _saveMappings(updated);
  }

  void _removeMapping(dynamic trackId) {
    final updated = _mappings.where((m) {
      final t = m['trackId'];
      final tInt = t is int ? t : int.tryParse(t.toString());
      final searchInt = trackId is int ? trackId : int.tryParse(trackId.toString());
      return tInt != searchInt;
    }).toList();
    _saveMappings(updated);
  }

  String _catName(dynamic catId) {
    if (catId == null) return '?';
    final id = catId is Map ? catId['_id']?.toString() : catId.toString();
    try {
      return widget.cats.firstWhere((c) => c.id == id).name;
    } catch (_) {
      return id ?? '?';
    }
  }

  @override
  Widget build(BuildContext context) {
    final assignedCatIds = _mappings.map((m) {
      final c = m['catId'];
      return c is Map ? c['_id']?.toString() : c?.toString();
    }).toSet();
    final availableCats = widget.cats.where((c) => !assignedCatIds.contains(c.id)).toList();

    return AlertDialog(
      backgroundColor: kBg2,
      title: Row(children: [
        const Text('📷 '),
        Expanded(child: Text('${widget.camera.name} — Mappings',
            style: const TextStyle(fontSize: 15))),
      ]),
      content: SizedBox(
        width: 400,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Track ID → Cat mappings',
                style: TextStyle(color: kTextMuted, fontSize: 12)),
            const Text('Track IDs are assigned by the Python detector.',
                style: TextStyle(color: Color(0xFF6B7280), fontSize: 11)),
            const SizedBox(height: 12),

            if (_error != null) ...[
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: const Color(0xFFEF4444).withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text('⚠️ $_error',
                    style: const TextStyle(color: Color(0xFFEF4444), fontSize: 11)),
              ),
              const SizedBox(height: 8),
            ],

            // Existing mappings
            if (_mappings.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: Text('No mappings yet.',
                    style: TextStyle(color: Color(0xFF6B7280), fontSize: 12,
                        fontStyle: FontStyle.italic)),
              )
            else
              ..._mappings.map((m) {
                final trackId = m['trackId'];
                return Container(
                  margin: const EdgeInsets.only(bottom: 6),
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: kBg3,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      decoration: BoxDecoration(
                        color: kPrimary.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text('Track $trackId',
                          style: const TextStyle(color: kPrimary,
                              fontWeight: FontWeight.bold, fontSize: 12)),
                    ),
                    const Padding(
                      padding: EdgeInsets.symmetric(horizontal: 8),
                      child: Text('→', style: TextStyle(color: Color(0xFF10B981))),
                    ),
                    Expanded(
                      child: Text(_catName(m['catId']),
                          style: const TextStyle(fontSize: 13)),
                    ),
                    IconButton(
                      icon: const Icon(Icons.close, size: 16, color: Color(0xFFEF4444)),
                      onPressed: _saving ? null : () => _removeMapping(trackId),
                      tooltip: 'Remove mapping',
                      constraints: const BoxConstraints(),
                      padding: const EdgeInsets.all(4),
                    ),
                  ]),
                );
              }),

            const Divider(color: kBorder, height: 20),
            const Text('Add Mapping',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
            const SizedBox(height: 10),

            Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              SizedBox(
                width: 90,
                child: TextField(
                  controller: _trackCtrl,
                  keyboardType: TextInputType.number,
                  style: const TextStyle(fontSize: 13),
                  decoration: InputDecoration(
                    labelText: 'Track ID',
                    labelStyle: const TextStyle(color: kTextMuted, fontSize: 12),
                    filled: true,
                    fillColor: kBg3,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kBorder)),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kBorder)),
                    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kPrimary)),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: DropdownButtonFormField<String>(
                  initialValue: _selectedCatId,
                  decoration: InputDecoration(
                    labelText: 'Cat',
                    labelStyle: const TextStyle(color: kTextMuted, fontSize: 12),
                    filled: true,
                    fillColor: kBg3,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kBorder)),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kBorder)),
                    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: kPrimary)),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                  ),
                  dropdownColor: kBg2,
                  style: const TextStyle(color: kText, fontSize: 13),
                  items: [
                    const DropdownMenuItem(value: null, child: Text('— select cat —',
                        style: TextStyle(color: kTextMuted))),
                    ...availableCats.map((c) =>
                        DropdownMenuItem(value: c.id, child: Text(c.name))),
                  ],
                  onChanged: (v) => setState(() => _selectedCatId = v),
                ),
              ),
            ]),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: (_saving || _selectedCatId == null || _trackCtrl.text.isEmpty)
                    ? null
                    : _addMapping,
                style: ElevatedButton.styleFrom(
                  backgroundColor: kPrimary,
                  foregroundColor: Colors.white,
                ),
                child: _saving
                    ? const SizedBox(width: 16, height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('+ Add Mapping'),
              ),
            ),
          ]),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Close'),
        ),
      ],
    );
  }
}

// ============================================================
// SHARED WIDGETS
// ============================================================

class _StatusBadge extends StatelessWidget {
  final String level;
  const _StatusBadge(this.level);

  @override
  Widget build(BuildContext context) {
    final color = alertColor(level);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: color.withValues(alpha: 0.3)),
      ),
      child: Text(capitalize(level),
          style: TextStyle(color: color, fontSize: 10, fontWeight: FontWeight.bold)),
    );
  }
}

// ============================================================
// EXTENSIONS
// ============================================================

extension ListTakeLast<T> on List<T> {
  List<T> takeLast(int n) => length <= n ? this : sublist(length - n);
}

// Runs the real app screens against the isolated test backend, without a phone or emulator.
import 'dart:convert';
import 'dart:io';

import 'package:cat_monitoring/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

const _port = 5200;
const serverUrl = 'http://127.0.0.1:$_port';

/// Uses real time and real network calls. Flutter's normal test setup blocks both.
class RealNetworkBinding extends LiveTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}

class TestBackend {
  TestBackend._(this._process);
  final Process _process;

  static Future<TestBackend> start() async {
    final process = await Process.start(
      'node', ['test/serve.js'],
      workingDirectory: '../cat-monitoring-backend',
      environment: {'PORT': '$_port', 'TEST_DB_NAME': 'catmon_flutter', 'STOP_ON_STDIN_END': '1'},
    );
    final output = StringBuffer();
    process.stdout.transform(utf8.decoder).listen(output.write);
    process.stderr.transform(utf8.decoder).listen(output.write);
    var exited = false;
    process.exitCode.then((_) => exited = true);

    final deadline = DateTime.now().add(const Duration(seconds: 30));
    while (!output.toString().contains('Isolated test server on')) {
      if (exited || DateTime.now().isAfter(deadline)) {
        process.kill();
        throw StateError('The test backend did not start:\n$output');
      }
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
    return TestBackend._(process);
  }

  Future<void> stop() async {
    await _process.stdin.close();
    await _process.exitCode;
  }
}

int _counter = 0;

/// A user created straight through the API, for setting up a test.
class TestUser {
  TestUser._(this.username, this.token, this.json);
  final String username, token;
  final Map<String, dynamic> json;
  static const password = 'secret123';

  static String newName(String prefix) => '$prefix${DateTime.now().millisecondsSinceEpoch}${++_counter}';

  static Future<TestUser> create([String prefix = 'user']) async {
    final name = newName(prefix);
    final body = await _send('POST', '/api/auth/register', null,
        {'username': name, 'email': '$name@example.com', 'password': password});
    return TestUser._(name, body['token'] as String, body['user'] as Map<String, dynamic>);
  }

  Future<dynamic> post(String path, Map<String, dynamic> body) => _send('POST', path, token, body);
  Future<dynamic> get(String path) => _send('GET', path, token);

  Future<Map<String, dynamic>> addCat(String name) async =>
      await post('/api/cats', {'name': name, 'breed': 'Persian'}) as Map<String, dynamic>;

  static Future<dynamic> _send(String method, String path, String? token, [Object? body]) async {
    final request = http.Request(method, Uri.parse('$serverUrl$path'))
      ..headers['Content-Type'] = 'application/json';
    if (token != null) request.headers['Authorization'] = 'Bearer $token';
    if (body != null) request.body = jsonEncode(body);
    final response = await http.Response.fromStream(await request.send());
    if (response.statusCode >= 300) {
      throw StateError('$method $path: ${response.statusCode} ${response.body}');
    }
    return jsonDecode(response.body);
  }
}

/// Without a real font every letter is a wide square, which causes false layout errors.
Future<void> loadRealFont() async {
  final folder = Directory('${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts');
  final wanted = RegExp(r'roboto-(regular|medium|bold)\.ttf$', caseSensitive: false);
  final files = folder.listSync().whereType<File>().where((file) => wanted.hasMatch(file.path));
  final loader = FontLoader('Roboto');
  for (final file in files) {
    loader.addFont(file.readAsBytes().then(ByteData.sublistView));
  }
  await loader.load();
}

extension AppTester on WidgetTester {
  /// Opens the app on a phone-sized screen, already signed in when [user] is given.
  Future<void> openApp({TestUser? user}) async {
    const phone = Size(412, 915);
    view.physicalSize = phone;
    view.devicePixelRatio = 1;
    await binding.setSurfaceSize(phone);
    addTearDown(view.reset);
    SharedPreferences.setMockInitialValues({});
    await ServerConfig.save(serverUrl);
    await AuthService.logout(); // forget the previous test's user
    SharedPreferences.setMockInitialValues({
      if (user != null) ...{
        'cm_remember': true,
        'cm_token': user.token,
        'cm_user': jsonEncode(user.json),
      },
    });
    await pumpWidget(const CatMonitorApp());
    await waitFor(user == null ? find.text('Sign In') : find.text('Live'));
  }

  Future<void> waitUntil(bool Function() done, String what) async {
    final deadline = DateTime.now().add(const Duration(seconds: 10));
    while (!done()) {
      if (DateTime.now().isAfter(deadline)) fail('Timed out waiting for $what');
      await pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> waitFor(Finder finder) => waitUntil(() => any(finder), '$finder');
  Future<void> waitUntilGone(Finder finder) => waitUntil(() => !any(finder), '$finder to go away');

  Future<void> tapOn(Finder finder) async {
    await waitFor(finder);
    await pump(const Duration(milliseconds: 350)); // let dialogs finish moving
    await tap(finder);
    await pump(const Duration(milliseconds: 350));
  }

  Future<void> openTab(String label) =>
      tapOn(find.descendant(of: find.byType(BottomNavigationBar), matching: find.text(label)).last);

  Future<void> type(String label, String text) =>
      enterText(find.widgetWithText(TextField, label), text);
}

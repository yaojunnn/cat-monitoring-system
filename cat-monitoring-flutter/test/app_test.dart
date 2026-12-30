// Needs Node and the test database: docker compose -f docker-compose.test.yml up -d --wait
import 'package:cat_monitoring/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import 'helpers/test_app.dart';

void main() {
  RealNetworkBinding();
  late TestBackend backend;
  setUpAll(() async {
    await loadRealFont();
    backend = await TestBackend.start();
  });
  tearDownAll(() => backend.stop());

  final inCats = find.byType(CatsTab);
  Finder catsTab(Finder finder) => find.descendant(of: inCats, matching: finder);
  Finder camerasTab(Finder finder) => find.descendant(of: find.byType(CamerasTab), matching: finder);
  Finder inDialog(Finder finder) => find.descendant(of: find.byType(AlertDialog), matching: finder);

  group('login', () {
    testWidgets('a new user can register and sees the welcome guide', (tester) async {
      await tester.openApp();
      await tester.tapOn(find.text('Register'));
      final name = TestUser.newName('new');
      await tester.type('Username', name);
      await tester.type('Email', '$name@example.com');
      await tester.type('Password', TestUser.password);
      await tester.tapOn(find.text('Create Account'));
      await tester.waitFor(find.text('Welcome to CatMon!'));
      await tester.tapOn(find.text('Get Started →'));
      await tester.tapOn(inDialog(find.text('Add Cat')));
      await tester.waitFor(catsTab(find.text('No cats registered yet.')).hitTestable());
    });

    testWidgets('a user can sign in and log out', (tester) async {
      final user = await TestUser.create();
      await user.addCat('Mochi');
      await tester.openApp();
      await tester.type('Username or Email', user.username);
      await tester.type('Password', TestUser.password);
      await tester.tapOn(find.widgetWithText(ElevatedButton, 'Sign In'));
      await tester.waitFor(find.text('Live Monitor'));
      await tester.tapOn(find.byIcon(Icons.logout));
      await tester.waitFor(find.text('Username or Email'));
      expect(AuthService.isLoggedIn, isFalse);
    });

    testWidgets('a wrong password and empty fields show an error', (tester) async {
      final user = await TestUser.create();
      await tester.openApp();
      await tester.tapOn(find.widgetWithText(ElevatedButton, 'Sign In'));
      await tester.waitFor(find.text('Please fill in all fields.'));
      await tester.type('Username or Email', user.username);
      await tester.type('Password', 'wrong-password');
      await tester.tapOn(find.widgetWithText(ElevatedButton, 'Sign In'));
      await tester.waitFor(find.byIcon(Icons.error_outline));
      expect(find.text('Please fill in all fields.'), findsNothing);
      expect(AuthService.isLoggedIn, isFalse);
    });
  });

  group('cats', () {
    testWidgets('cats can be added, edited and deleted', (tester) async {
      final user = await TestUser.create();
      await user.addCat('First');
      await tester.openApp(user: user);

      for (final name in ['Mochi', 'Luna']) {
        await tester.openTab('Cats');
        await tester.tapOn(catsTab(find.text('Add Cat')));
        await tester.type('Name *', name);
        await tester.type('Breed *', 'Siamese');
        await tester.tapOn(inDialog(find.text('Add Cat')));
        await tester.openTab('Cats');
        await tester.waitFor(catsTab(find.text(name)));
      }

      await tester.tapOn(catsTab(find.byTooltip('Edit')).first); // newest first: Luna
      await tester.type('Name *', 'Luna Junior');
      await tester.tapOn(find.text('Update'));
      await tester.waitFor(catsTab(find.text('Luna Junior')));

      await tester.tapOn(catsTab(find.byTooltip('Delete')).first);
      await tester.tapOn(inDialog(find.text('Delete')));
      await tester.waitUntilGone(catsTab(find.text('Luna Junior')));

      final saved = await user.get('/api/cats') as List;
      expect(saved.map((c) => c['name']), ['Mochi', 'First']);
    });

    testWidgets('a shared cat can be seen but not edited', (tester) async {
      final owner = await TestUser.create('owner');
      final viewer = await TestUser.create('viewer');
      final cat = await owner.addCat('Mochi');
      final share = await owner.post('/api/share', {'catId': cat['_id']});
      await viewer.post('/api/share/accept', {'token': share['token']});
      await tester.openApp(user: viewer);
      await tester.openTab('Cats');
      await tester.waitFor(catsTab(find.text('SHARED')));
      expect(catsTab(find.byTooltip('Edit')), findsNothing);
      expect(catsTab(find.byTooltip('Delete')), findsNothing);
    });

    testWidgets("the monitor shows the cat's newest activity", (tester) async {
      final user = await TestUser.create();
      final cat = await user.addCat('Mochi');
      await user.post('/api/monitoring', {'catId': cat['_id'], 'activity': 'eating', 'zone': 'Kitchen'});
      await user.post('/api/monitoring', {'catId': cat['_id'], 'activity': 'playing', 'zone': 'Garden'});
      await tester.openApp(user: user);
      final monitor = find.byType(MonitorTab);
      await tester.waitFor(find.descendant(of: monitor, matching: find.text('LIVE')));
      expect(find.descendant(of: monitor, matching: find.text('Playing')), findsOneWidget);
      expect(find.descendant(of: monitor, matching: find.text('Eating')), findsNothing);
    });
  });

  group('cameras', () {
    testWidgets('a camera can be added and deleted', (tester) async {
      final user = await TestUser.create();
      await user.addCat('Mochi');
      await tester.openApp(user: user);
      await tester.openTab('Cameras');
      await tester.tapOn(camerasTab(find.text('Add Camera')));
      await tester.type('Camera Name *', 'Garden');
      await tester.type('RTSP URL *', 'rtsp://camera.invalid/stream1');
      await tester.tapOn(camerasTab(find.text('Add Camera')).last);
      await tester.waitFor(camerasTab(find.text('rtsp://camera.invalid/stream1')));
      expect(await user.get('/api/cameras'), hasLength(1));

      await tester.tapOn(find.byTooltip('Delete camera'));
      await tester.tapOn(inDialog(find.text('Delete')));
      await tester.waitFor(find.text('No cameras added yet'));
      expect(await user.get('/api/cameras'), isEmpty);
    });

    testWidgets('live view shows the camera picture', (tester) async {
      final user = await TestUser.create();
      await user.addCat('Mochi');
      await user.post('/api/cameras', {'name': 'Hall', 'source': '1'});
      await tester.openApp(user: user);
      await tester.openTab('Live');
      final picture = find.descendant(of: find.byType(LiveCamerasTab), matching: find.byType(RawImage));
      await tester.waitUntil(
          () => tester.any(picture) && tester.widget<RawImage>(picture).image?.width == 32, 'the camera picture');
    });
  });

  group('alerts', () {
    testWidgets('a new alert appears live and can be resolved', (tester) async {
      final user = await TestUser.create();
      final cat = await user.addCat('Mochi');
      await tester.openApp(user: user);
      await tester.openTab('Alerts');
      await tester.waitFor(find.text('No active alerts'));
      await tester.pump(const Duration(seconds: 1)); // "Live" is shown just before the socket is open

      await user.post('/api/alerts', {'catId': cat['_id'], 'alertType': 'no_eating', 'message': 'Mochi has not eaten'});
      await tester.waitFor(find.text('Mochi has not eaten'));
      expect(find.text('1 unresolved'), findsOneWidget);

      await tester.tapOn(find.text('Resolve'));
      await tester.waitFor(find.text('No active alerts'));
      expect(await user.get('/api/alerts?resolved=false'), isEmpty);
    });

    testWidgets('View Clip opens a link that works without a login', (tester) async {
      final opened = <String>[];
      const launcher = MethodChannel('plugins.flutter.io/url_launcher');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(launcher, (call) async {
        opened.add((call.arguments as Map)['url'] as String);
        return true;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(launcher, null));

      final user = await TestUser.create();
      final cat = await user.addCat('Mochi');
      await user.post('/api/alerts/demo', {'catId': cat['_id'], 'clipFile': 'missing.mp4'});
      await tester.openApp(user: user);
      await tester.openTab('Alerts');
      await tester.tapOn(find.text('View Clip'));
      await tester.waitUntil(() => opened.isNotEmpty, 'the clip link');
      expect(opened.single, isNot(contains(user.token)));
      // The test server has no video, so 404 (not 401) proves the link was accepted.
      expect((await http.get(Uri.parse(opened.single))).statusCode, 404);
    });
  });

  testWidgets('every tab opens without errors', (tester) async {
    final user = await TestUser.create();
    final cat = await user.addCat('Mochi');
    await user.post('/api/monitoring', {'catId': cat['_id'], 'activity': 'eating', 'zone': 'Kitchen'});
    await tester.openApp(user: user);
    for (final tab in ['Live', 'Cats', 'Alerts', 'Cameras', 'Reports', 'Settings', 'Monitor']) {
      await tester.openTab(tab);
      await tester.pump(const Duration(milliseconds: 300));
      expect(tester.takeException(), isNull, reason: tab);
    }
  });
}

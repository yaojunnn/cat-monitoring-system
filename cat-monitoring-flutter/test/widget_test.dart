import 'package:flutter_test/flutter_test.dart';
import 'package:cat_monitoring/main.dart';

void main() {
  testWidgets('App smoke test', (WidgetTester tester) async {
    await tester.pumpWidget(const CatMonitorApp());
    expect(find.byType(CatMonitorApp), findsOneWidget);
  });
}

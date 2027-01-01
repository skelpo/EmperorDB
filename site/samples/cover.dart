import 'package:emperordb/emperordb.dart';

void main() {
  final db = Database.open('data');
  try {
    final settings = db.bucket('settings');
    settings.put('cover', 'Night skies');
    db.commit();
  } finally {
    db.close();
  }
}

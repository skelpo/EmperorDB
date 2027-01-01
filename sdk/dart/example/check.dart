import 'package:emperordb/emperordb.dart';
import 'dart:typed_data';

void main() {
  final db = Database.open('data');
  try {
    final b = db.bucket('settings');
    b.put('cover', 'Night skies');
    b.put('blob', Uint8List.fromList([0, 255]));
    if (b.get('blob')!.join(',') != '0,255') throw StateError('blob');
    final t =
        db.table('posts', 'id i64, slug text, views i32 = 0; unique slug');
    t.buildIndexes();
    final id = t.insert({'slug': 'night', 'views': 7});
    db.transaction(() => t.update(id, {'views': 9}));
    try {
      db.transaction(() {
        b.put('cover', 'broken');
        t.insert({'slug': 'night'});
      });
      throw StateError('duplicate');
    } on DatabaseException catch (e) {
      if (e.code != 7) rethrow;
    }
    if (t.find('slug', ['night']).single['views'] != 9 ||
        t.get(id)!['slug'] != 'night' ||
        t.sum('views') != 9) throw StateError('query');
    db.saveStart();
    db.commit();
    if (!db.saveDone()) throw StateError('save');
    db.backup('backup');
  } finally {
    db.close();
  }
}

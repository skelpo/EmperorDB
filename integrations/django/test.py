"""python test.py /path/to/emperordb-server /path/to/emperor.so"""
from pathlib import Path
import sys
import tempfile

import django
from django.conf import settings

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "sqlite-vfs"))
from fixture import server

with tempfile.TemporaryDirectory() as root:
    path = Path(root) / "db"
    settings.configure(
        INSTALLED_APPS=["django.contrib.contenttypes"],
        DATABASES={"default": {
            "ENGINE": "emperordb_django",
            "NAME": path / "main.emperor",
            "EMPEROR_EXTENSION": Path(sys.argv[2]).resolve(),
        }},
    )
    django.setup()
    from django.core.management import call_command
    from django.db import IntegrityError, connection, models, transaction

    class Post(models.Model):
        slug = models.SlugField(unique=True)
        views = models.IntegerField(default=0)

        class Meta:
            app_label = "demo"

    with server(sys.argv[1], path):
        call_command("migrate", interactive=False, verbosity=0)
        with connection.schema_editor() as editor:
            editor.create_model(Post)
        Post.objects.create(slug="hello")
        try:
            with transaction.atomic():
                Post.objects.filter(slug="hello").update(views=99)
                Post.objects.create(slug="hello")
        except IntegrityError:
            pass
        assert Post.objects.get().views == 0
        Post.objects.update(views=models.F("views") + 1)
        connection.close()
    with server(sys.argv[1], path):
        assert Post.objects.get(slug="hello").views == 1
        assert Post.objects.all().delete()[0] == 1
        connection.close()
        print("Django", django.get_version(), "migrations, CRUD and rollback passed")

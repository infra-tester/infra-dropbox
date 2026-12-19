import io
import tempfile
import unittest
from pathlib import Path

from app import create_app, rate_limit
from tests.support import make_client


class FileSharingTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        self.application = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": root / "messages.db",
                "UPLOAD_DIR": root / "uploads",
                "MAX_FILE_SIZE": 8,
                "MAX_STORAGE_SIZE": 10,
                "ADMIN_PASSWORD": "test-admin",
            }
        )
        rate_limit.reset()
        self.client = make_client(self.application)

    def tearDown(self):
        self.temp_dir.cleanup()

    def upload(self, content=b"data", filename="sample.txt"):
        return self.client.post(
            "/api/files",
            data={"file": (io.BytesIO(content), filename)},
            content_type="multipart/form-data",
        )

    def test_upload_form_and_file_list_live_on_the_single_page(self):
        app_page = self.client.get("/")
        files_redirect = self.client.get("/files")

        self.assertEqual(app_page.status_code, 200)
        self.assertIn(b'id="file-upload-form"', app_page.data)
        self.assertIn(b'id="file-list"', app_page.data)
        self.assertEqual(files_redirect.status_code, 302)
        self.assertEqual(files_redirect.headers["Location"], "/#files")

    def test_upload_and_list_metadata(self):
        response = self.upload(b"hello", "../../hello.TXT")

        self.assertEqual(response.status_code, 201)
        listed = self.client.get("/api/files").get_json()
        self.assertEqual(listed["used_bytes"], 5)
        self.assertEqual(listed["max_bytes"], 10)
        self.assertEqual(listed["files"][0]["filename"], "hello.TXT")
        self.assertEqual(listed["files"][0]["size"], 5)

    def test_accepts_empty_files(self):
        response = self.upload(b"", "empty.txt")

        self.assertEqual(response.status_code, 201)
        files = self.client.get("/api/files").get_json()["files"]
        self.assertEqual(files[0]["size"], 0)

    def test_accepts_additional_image_audio_and_video_formats(self):
        for extension in (".heic", ".mp3", ".mp4"):
            with self.subTest(extension=extension):
                response = self.upload(b"x", f"sample{extension}")
                self.assertEqual(response.status_code, 201)

    def test_rejects_disallowed_and_oversized_files(self):
        self.assertEqual(self.upload(filename="script.exe").status_code, 415)
        self.assertEqual(self.upload(b"123456789").status_code, 413)
        self.assertEqual(self.client.get("/api/files").get_json()["files"], [])
        self.assertEqual(list((Path(self.temp_dir.name) / "uploads").iterdir()), [])

    def test_rejects_upload_that_would_exceed_storage_quota(self):
        self.assertEqual(self.upload(b"123456").status_code, 201)
        response = self.upload(b"12345", "second.txt")

        self.assertEqual(response.status_code, 413)
        self.assertIn("storage limit", response.get_json()["error"])
        listed = self.client.get("/api/files").get_json()
        self.assertEqual(len(listed["files"]), 1)
        self.assertEqual(listed["used_bytes"], 6)

    def test_download_is_an_attachment(self):
        self.upload(b"hello", "notes.txt")
        file_id = self.client.get("/api/files").get_json()["files"][0]["id"]

        with self.client.get(f"/api/files/{file_id}/download") as response:
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data, b"hello")
            self.assertIn("attachment", response.headers["Content-Disposition"])
            self.assertIn("notes.txt", response.headers["Content-Disposition"])

    def test_delete_requires_admin_sign_in_and_removes_file(self):
        self.upload(b"hello", "notes.txt")
        file_id = self.client.get("/api/files").get_json()["files"][0]["id"]
        endpoint = f"/api/files/{file_id}/delete"

        self.assertEqual(self.client.post(endpoint).status_code, 401)
        response = self.client.post("/api/admin/login", json={"password": "test-admin"})
        self.assertEqual(response.status_code, 204)

        self.assertEqual(self.client.post(endpoint).status_code, 204)
        listed = self.client.get("/api/files").get_json()
        self.assertEqual(listed["files"], [])
        self.assertEqual(listed["used_bytes"], 0)

    def test_unsupported_type_request_can_be_approved_by_admin(self):
        listed = self.client.get("/api/files").get_json()
        self.assertIn(".txt", listed["allowed_extensions"])
        self.assertNotIn(".exe", listed["allowed_extensions"])

        response = self.client.post(
            "/api/files/type-requests", json={"extension": ".EXE"}
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["extension"], ".exe")

        duplicate = self.client.post(
            "/api/files/type-requests", json={"extension": ".exe"}
        )
        self.assertEqual(duplicate.status_code, 200)
        self.assertTrue(duplicate.get_json()["already_requested"])

        self.assertEqual(
            self.client.get("/api/admin/extension-requests").status_code, 401
        )
        login = self.client.post(
            "/api/admin/login", json={"password": "test-admin"}
        )
        self.assertEqual(login.status_code, 204)
        requests = self.client.get(
            "/api/admin/extension-requests"
        ).get_json()["requests"]
        self.assertEqual([item["extension"] for item in requests], [".exe"])

        approved = self.client.post(
            f"/api/admin/extension-requests/{requests[0]['id']}/approve"
        )
        self.assertEqual(approved.status_code, 200)
        self.assertIn(
            ".exe", approved.get_json()["settings"]["allowed_extensions"]
        )
        self.assertEqual(
            self.client.get("/api/admin/extension-requests").get_json()["requests"],
            [],
        )
        self.assertIn(
            ".exe", self.client.get("/api/files").get_json()["allowed_extensions"]
        )
        self.assertEqual(self.upload(b"x", "program.exe").status_code, 201)

    def test_admin_can_deny_a_type_request(self):
        self.client.post("/api/files/type-requests", json={"extension": ".bin"})
        self.client.post("/api/admin/login", json={"password": "test-admin"})
        requests = self.client.get(
            "/api/admin/extension-requests"
        ).get_json()["requests"]
        denied = self.client.post(
            f"/api/admin/extension-requests/{requests[0]['id']}/deny"
        )
        self.assertEqual(denied.status_code, 204)
        self.assertEqual(
            self.client.get("/api/admin/extension-requests").get_json()["requests"],
            [],
        )
        self.assertNotIn(
            ".bin", self.client.get("/api/files").get_json()["allowed_extensions"]
        )

    def test_type_request_rejects_bad_extension(self):
        for value in ("", "..", ".toolongextensionname123", "a b"):
            with self.subTest(value=value):
                response = self.client.post(
                    "/api/files/type-requests", json={"extension": value}
                )
                self.assertEqual(response.status_code, 400)


def build_multipart(parts, boundary="testboundary"):
    body = bytearray()

    for name, filename, content in parts:
        body.extend(b"--" + boundary.encode() + b"\r\n")
        if filename is None:
            body.extend(
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode()
            )
        else:
            body.extend(
                (
                    f'Content-Disposition: form-data; name="{name}"; '
                    f'filename="{filename}"\r\n'
                    "Content-Type: application/octet-stream\r\n\r\n"
                ).encode()
            )
        body.extend(content)
        body.extend(b"\r\n")

    body.extend(b"--" + boundary.encode() + b"--\r\n")
    return boundary, bytes(body)


class StreamingUploadTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        self.application = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": root / "messages.db",
                "UPLOAD_DIR": root / "uploads",
                "MAX_FILE_SIZE": 3 * 1024 * 1024,
                "MAX_STORAGE_SIZE": 5 * 1024 * 1024,
            }
        )
        rate_limit.reset()
        self.client = make_client(self.application)

    def tearDown(self):
        self.temp_dir.cleanup()

    def post_body(self, boundary, body):
        return self.client.post(
            "/api/files",
            data=body,
            content_type=f"multipart/form-data; boundary={boundary}",
        )

    def test_large_upload_spans_chunks_and_keeps_exact_content(self):
        content = (b"line\r\n--not-the-boundary\r\n" * 50000) + b"tail"
        self.assertGreater(len(content), 1024 * 1024)
        boundary, body = build_multipart([("file", "big.txt", content)])

        response = self.post_body(boundary, body)

        self.assertEqual(response.status_code, 201)
        file_id = self.client.get("/api/files").get_json()["files"][0]["id"]
        download = self.client.get(f"/api/files/{file_id}/download")
        self.assertEqual(download.data, content)

    def test_file_field_is_found_after_other_form_fields(self):
        boundary, body = build_multipart([
            ("note", None, b"hello"),
            ("file", "notes.txt", b"content"),
            ("extra", None, b"after"),
        ])

        response = self.post_body(boundary, body)

        self.assertEqual(response.status_code, 201)
        listed = self.client.get("/api/files").get_json()["files"]
        self.assertEqual(listed[0]["size"], 7)
        file_id = listed[0]["id"]
        self.assertEqual(
            self.client.get(f"/api/files/{file_id}/download").data, b"content"
        )

    def test_malformed_multipart_is_rejected(self):
        response = self.client.post(
            "/api/files",
            data=b"not a multipart body",
            content_type="multipart/form-data; boundary=testboundary",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/files").get_json()["files"], [])

    def test_missing_file_field_is_rejected(self):
        boundary, body = build_multipart([("note", None, b"hello")])

        response = self.post_body(boundary, body)

        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/files").get_json()["files"], [])


if __name__ == "__main__":
    unittest.main()

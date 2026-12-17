import tempfile
import unittest
from pathlib import Path

from app import create_app
from tests.support import make_client


class MessageStrikeTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        self.application = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": root / "messages.db",
                "UPLOAD_DIR": root / "uploads",
                "ADMIN_PASSWORD": "admin-secret",
            }
        )
        self.client = make_client(self.application)
        login = self.client.post(
            "/api/admin/login", json={"password": "admin-secret"}
        )
        self.assertEqual(login.status_code, 204)

    def tearDown(self):
        self.temp_dir.cleanup()

    def create_message(self, content="one\ntwo\nthree"):
        response = self.client.post("/send", data={"message": content})
        self.assertEqual(response.status_code, 302)
        return self.client.get("/api/messages").get_json()[0]

    def strike(self, message_id, payload, client=None):
        return (client or self.client).post(
            f"/api/messages/{message_id}/strike", json=payload
        )

    def test_whole_message_strike_toggles_and_persists(self):
        message = self.create_message()

        response = self.strike(message["id"], {"action": "whole"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"struck": True, "struck_lines": []})
        stored = self.client.get("/api/messages").get_json()[0]
        self.assertTrue(stored.get("struck"))
        self.assertNotIn("struck_lines", stored)

        response = self.strike(message["id"], {"action": "whole"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"struck": False, "struck_lines": []})
        stored = self.client.get("/api/messages").get_json()[0]
        self.assertNotIn("struck", stored)
        self.assertNotIn("struck_lines", stored)

    def test_line_strike_toggles_single_line(self):
        message = self.create_message()

        response = self.strike(message["id"], {"action": "line", "line": 1})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.get_json(), {"struck": False, "struck_lines": [1]}
        )
        self.assertEqual(
            self.client.get("/api/messages").get_json()[0].get("struck_lines"),
            [1],
        )

        response = self.strike(message["id"], {"action": "line", "line": 1})
        self.assertEqual(response.get_json(), {"struck": False, "struck_lines": []})
        stored = self.client.get("/api/messages").get_json()[0]
        self.assertNotIn("struck_lines", stored)

    def test_striking_every_line_marks_whole_message(self):
        message = self.create_message()

        self.strike(message["id"], {"action": "line", "line": 0})
        self.strike(message["id"], {"action": "line", "line": 2})
        response = self.strike(message["id"], {"action": "line", "line": 1})

        self.assertEqual(response.get_json(), {"struck": True, "struck_lines": []})
        stored = self.client.get("/api/messages").get_json()[0]
        self.assertTrue(stored.get("struck"))
        self.assertNotIn("struck_lines", stored)

    def test_clicking_a_line_of_a_struck_message_unstrikes_only_that_line(self):
        message = self.create_message()
        self.strike(message["id"], {"action": "whole"})

        response = self.strike(message["id"], {"action": "line", "line": 0})

        self.assertEqual(
            response.get_json(), {"struck": False, "struck_lines": [1, 2]}
        )

    def test_rejects_invalid_requests(self):
        message = self.create_message()

        response = self.strike(999999, {"action": "whole"})
        self.assertEqual(response.status_code, 404)

        for payload in (
            {},
            {"action": "other"},
            {"action": "line"},
            {"action": "line", "line": -1},
            {"action": "line", "line": 3},
            {"action": "line", "line": "1"},
            {"action": "line", "line": True},
        ):
            with self.subTest(payload=payload):
                response = self.strike(message["id"], payload)
                self.assertEqual(response.status_code, 400)
                self.assertIn("error", response.get_json())

    def test_requires_admin_sign_in(self):
        message = self.create_message()
        guest_client = make_client(self.application)

        response = self.strike(
            message["id"], {"action": "whole"}, client=guest_client
        )

        self.assertEqual(response.status_code, 401)
        stored = self.client.get("/api/messages").get_json()[0]
        self.assertNotIn("struck", stored)

    def test_rejects_cross_origin_writes(self):
        message = self.create_message()
        no_origin_client = make_client(self.application, origin=None)

        response = self.strike(
            message["id"], {"action": "whole"}, client=no_origin_client
        )

        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()

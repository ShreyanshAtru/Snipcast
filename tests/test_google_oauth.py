from urllib.parse import parse_qs, urlsplit

import httpx

from app.google_oauth import GoogleOAuth


def test_oauth_pkce_code_exchange_and_refresh_token_retention():
    requests = []

    def google_stub(request):
        requests.append(request)
        form = parse_qs(request.content.decode())
        assert form["client_id"] == ["client-id"]
        assert form["client_secret"] == ["client-secret"]
        if form["grant_type"] == ["authorization_code"]:
            assert form["code_verifier"] == ["pkce-verifier"]
            return httpx.Response(
                200,
                json={"access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600},
            )
        assert form["grant_type"] == ["refresh_token"]
        assert form["refresh_token"] == ["refresh-1"]
        return httpx.Response(200, json={"access_token": "access-2", "expires_in": 3600})

    oauth = GoogleOAuth(
        "client-id",
        "client-secret",
        ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/youtube.upload"],
        transport=httpx.MockTransport(google_stub),
    )
    url = oauth.authorization_url(
        "https://snipcast.example/oauth/callback", "csrf-state", "pkce-challenge"
    )
    query = parse_qs(urlsplit(url).query)
    assert query["state"] == ["csrf-state"]
    assert query["code_challenge_method"] == ["S256"]
    assert query["access_type"] == ["offline"]

    tokens = oauth.exchange_code("authorization-code", "https://snipcast.example/oauth/callback", "pkce-verifier")
    refreshed = oauth.refresh(tokens["refresh_token"])

    assert tokens["access_token"] == "access-1"
    assert refreshed["access_token"] == "access-2"
    assert refreshed["refresh_token"] == "refresh-1"
    assert len(requests) == 2

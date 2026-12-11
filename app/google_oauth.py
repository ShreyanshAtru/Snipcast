"""Server-side OAuth helpers for Google Drive and YouTube connections."""

from urllib.parse import urlencode

import httpx


AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"


class GoogleOAuthError(Exception):
    pass


class GoogleOAuth:
    def __init__(self, client_id: str, client_secret: str, scopes: list[str], transport=None):
        self.client_id = str(client_id or "").strip()
        self.client_secret = str(client_secret or "").strip()
        self.scopes = [str(scope).strip() for scope in scopes if str(scope).strip()]
        self._transport = transport
        if not self.client_id or not self.client_secret or not self.scopes:
            raise GoogleOAuthError("Google OAuth client and scopes must be configured")

    def authorization_url(self, redirect_uri: str, state: str, code_challenge: str) -> str:
        if not redirect_uri or not state or not code_challenge:
            raise GoogleOAuthError("OAuth redirect URI, state, and PKCE challenge are required")
        return AUTHORIZATION_ENDPOINT + "?" + urlencode(
            {
                "client_id": self.client_id,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": " ".join(self.scopes),
                "access_type": "offline",
                "include_granted_scopes": "true",
                "prompt": "consent",
                "state": state,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
            }
        )

    def exchange_code(
        self, code: str, redirect_uri: str, code_verifier: str
    ) -> dict:
        if not code or not redirect_uri or not code_verifier:
            raise GoogleOAuthError("OAuth code exchange is missing required values")
        return self._token_request(
            {
                "code": code,
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": code_verifier,
            }
        )

    def refresh(self, refresh_token: str) -> dict:
        if not refresh_token:
            raise GoogleOAuthError("Google refresh token is missing")
        result = self._token_request(
            {
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            }
        )
        result["refresh_token"] = result.get("refresh_token") or refresh_token
        return result

    def _token_request(self, payload: dict) -> dict:
        try:
            with httpx.Client(
                timeout=httpx.Timeout(30, connect=10),
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = client.post(
                    TOKEN_ENDPOINT,
                    data=payload,
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                )
        except httpx.HTTPError as exc:
            raise GoogleOAuthError("Google OAuth token request failed") from exc
        if not response.is_success:
            # Do not surface Google's response body: it can include request details.
            raise GoogleOAuthError(f"Google OAuth returned HTTP {response.status_code}")
        try:
            data = response.json()
        except ValueError as exc:
            raise GoogleOAuthError("Google OAuth returned an invalid token response") from exc
        if not isinstance(data, dict) or not data.get("access_token"):
            raise GoogleOAuthError("Google OAuth token response is missing access_token")
        if data.get("token_type", "Bearer").lower() != "bearer":
            raise GoogleOAuthError("Google OAuth returned an unsupported token type")
        return {
            "access_token": data["access_token"],
            "refresh_token": data.get("refresh_token"),
            "expires_in": int(data.get("expires_in", 0)),
            "scope": data.get("scope", ""),
            "token_type": "Bearer",
        }

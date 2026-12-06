import os, json, base64, time
for name in ("ADMIN_JWT", "MEMBER_JWT"):
	token = os.environ.get(name, "")
	try:
		part = token.split(".")[1]
		claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
		print(name, "belongs to", claims.get("email"), "| minutes left:", int(claims["exp"] - time.time()) // 60)
	except Exception:
		print(name, "is not a token (length", len(token), ")")

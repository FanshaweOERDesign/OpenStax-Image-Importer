# OpenStax Image Importer

## Health monitoring

Set `TARGET_HEALTH_SECRET` to a non-empty shared secret in the service's
environment. Send `GET /health` with the same value in `x-health-secret` and a
correlation ID in `x-request-id`. The service logs the request ID and outcome,
but never logs the secret or returns error details. The response is HTTP 200
when healthy, 503 when unhealthy or the secret is not configured, and 401 for
an incorrect or missing secret. Responses are not cacheable.

The check verifies that the application HTML and local sanitization library are
readable and that Puppeteer can start Chromium and create a page. It has a
9-second deadline, shares concurrent checks, and cleans up the browser. The
browser creates a temporary profile as part of launching; the check does not
modify application data. Image and title URLs are user-supplied, so their
individual remote hosts are not probed. External CDN availability is not
checked.

The server listens on `::` for Railway private IPv6 networking. This does not
make the endpoint private when a public domain is configured; the shared secret
is required on both networks. Verify the deployed private hostname, port, and
route before enabling monitoring.

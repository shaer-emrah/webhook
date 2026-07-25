# Webhook Workflow

## Main Flow

1. A webhook comes into the server.
   -> The provider is `stripe`, `twilio`, or `jobber`.

2. The server reads the raw body.
   -> This is the exact body that came in.

3. The server parses the body.
   -> This creates a normalized version of the payload.

4. The server verifies the signature in production.
   -> If the signature is valid, continue.
   -> If the signature is invalid, return `401`.
   -> If the signature is invalid, do not save the webhook.

5. The server creates a fingerprint for the event.
   -> It uses the provider event ID when possible.
   -> If no event ID exists, it hashes the raw body.

6. The server checks Redis for this fingerprint.
   -> If the event was already archived, stop here.
   -> If it is new, continue.

7. The server builds two versions of the event.
   -> A small summary for SQS.
   -> A full envelope with raw body, parsed body, headers, and metadata.

8. The server sends the summary to the provider's SQS queue.
   -> `stripe` goes to the Stripe queue.
   -> `twilio` goes to the Twilio queue.
   -> `jobber` goes to the Jobber queue.

9. If the SQS send succeeds:
   -> Save the full envelope to S3.
   -> Use the main `requests/` path.

10. The S3 `requests/` path has provider directories.
   -> `requests/stripe/<year>/<month>/<day>/<fingerprint>.json`
   -> `requests/twilio/<year>/<month>/<day>/<fingerprint>.json`
   -> `requests/jobber/<year>/<month>/<day>/<fingerprint>.json`

11. If the S3 write succeeds:
   -> Mark the event as archived in Redis.
   -> Return success.

........................................................

## If SQS Send Fails

1. If the SQS send fails:
   -> The event is not lost yet.
   -> The server tries to save the full envelope for recovery.

2. The server writes the failed event to S3.
   -> Use the `queue-failed/` path.

3. The S3 `queue-failed/` path has provider directories.
   -> `queue-failed/stripe/<year>/<month>/<day>/<fingerprint>.json`
   -> `queue-failed/twilio/<year>/<month>/<day>/<fingerprint>.json`
   -> `queue-failed/jobber/<year>/<month>/<day>/<fingerprint>.json`

4. If the `queue-failed/` S3 write succeeds:
   -> Save `queue-failed` state in Redis.
   -> Record where the failed file is stored.
   -> Return success because the event is recoverable.

5. If the `queue-failed/` S3 write fails:
   -> Save the full envelope locally on disk.

6. Local failed storage also has provider directories.
   -> `queue-failed/stripe/...`
   -> `queue-failed/twilio/...`
   -> `queue-failed/jobber/...`

7. If the local save succeeds:
   -> Save `queue-failed` state in Redis.
   -> Record the local file path.
   -> Return success because the event is recoverable.

8. If the local save also fails:
   -> Return `500`.
   -> The event may be lost.

........................................................

## If S3 Archive Fails After SQS Success

1. Sometimes the SQS send works, but the main S3 archive fails.
   -> This means downstream delivery worked.
   -> The full request still needs durable storage.

2. In that case, the server saves the full envelope locally.
   -> This is treated as `s3-failed`.

3. Local `s3-failed` storage has provider directories.
   -> `s3-failed/stripe/...`
   -> `s3-failed/twilio/...`
   -> `s3-failed/jobber/...`

4. If the local save succeeds:
   -> Save `s3-failed` state in Redis.
   -> Record that SQS already succeeded.
   -> Return success because the event is recoverable.

5. If the local save fails:
   -> The event cannot be preserved safely.
   -> Return failure.

........................................................

## Recovery Flow

1. A background recovery job runs on an interval.
   -> It looks for failed events.

2. It checks all providers.
   -> `stripe`
   -> `twilio`
   -> `jobber`

3. It checks these failed locations.
   -> Local `queue-failed/...`
   -> Local `s3-failed/...`
   -> S3 `queue-failed/...`

4. If the event is already archived:
   -> Delete the stale failed copy.
   -> Stop.

5. If the event still needs queue delivery:
   -> Retry the SQS send first.

6. If queue delivery succeeds:
   -> Retry the main S3 archive to `requests/...`.

7. If recovery succeeds:
   -> Delete the failed local or S3 copy.
   -> Mark the event as archived in Redis.

8. If recovery fails:
   -> Increase the attempt count.
   -> Wait until the next retry time.

9. If too many retries fail:
   -> Mark the event as `exhausted`.
   -> Move it into exhausted storage.

10. Exhausted storage also has provider directories.
   -> `exhausted/stripe/...`
   -> `exhausted/twilio/...`
   -> `exhausted/jobber/...`

........................................................

## Simple Summary

1. Webhook comes in.
2. Verify signature.
3. Build raw and parsed versions.
4. Build a small SQS message.
5. Send to the provider's SQS queue.
6. Save the full event to `requests/<provider>/...`.
7. If SQS fails, save to `queue-failed/<provider>/...`.
8. If main S3 archive fails, save locally under `s3-failed/<provider>/...`.
9. Retry failed items in the background.

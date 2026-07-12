import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import {
  SendMessageCommand,
  SQSClient,
  type SQSClientConfig,
} from "@aws-sdk/client-sqs";
import type { QueueMessage } from "./providers";
import { safeEnv } from "../safeEnv";

export type S3ClientLike = Pick<S3Client, "send" | "destroy">;
export type SqsClientLike = Pick<SQSClient, "send" | "destroy">;

export function createS3Client() {
  const config: S3ClientConfig = {
    region: safeEnv.AWS_REGION,
    forcePathStyle: safeEnv.AWS_S3_FORCE_PATH_STYLE,
  };

  if (safeEnv.AWS_S3_ENDPOINT) {
    config.endpoint = safeEnv.AWS_S3_ENDPOINT;
  }

  if (safeEnv.AWS_ACCESS_KEY_ID || safeEnv.AWS_SECRET_ACCESS_KEY) {
    config.credentials = {
      accessKeyId: safeEnv.AWS_ACCESS_KEY_ID,
      secretAccessKey: safeEnv.AWS_SECRET_ACCESS_KEY,
    };
  }

  return new S3Client(config);
}

export function createSqsClient() {
  const config: SQSClientConfig = {
    region: safeEnv.AWS_REGION,
  };

  if (safeEnv.AWS_SQS_ENDPOINT) {
    config.endpoint = safeEnv.AWS_SQS_ENDPOINT;
  }

  if (safeEnv.AWS_ACCESS_KEY_ID || safeEnv.AWS_SECRET_ACCESS_KEY) {
    config.credentials = {
      accessKeyId: safeEnv.AWS_ACCESS_KEY_ID,
      secretAccessKey: safeEnv.AWS_SECRET_ACCESS_KEY,
    };
  }

  return new SQSClient(config);
}

export async function ensureBucketExists(s3Client: S3ClientLike, bucket: string) {
  try {
    await s3Client.send(new HeadBucketCommand({
      Bucket: bucket,
    }));
  }
  catch (error) {
    if (!isMissingBucketError(error)) {
      throw error;
    }

    await s3Client.send(new CreateBucketCommand({
      Bucket: bucket,
    }));
  }
}

export async function sendQueueMessage(
  sqsClient: SqsClientLike,
  queueUrl: string,
  message: QueueMessage,
) {
  await sqsClient.send(new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify(message),
  }));
}

export async function putJsonToS3(
  s3Client: S3ClientLike,
  options: {
    bucket: string;
    key: string;
    body: unknown;
  },
) {
  await s3Client.send(new PutObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
    Body: JSON.stringify(options.body, null, 2),
    ContentType: "application/json",
  }));
}

export async function getJsonFromS3<T>(
  s3Client: S3ClientLike,
  options: {
    bucket: string;
    key: string;
  },
): Promise<T> {
  const response = await s3Client.send(new GetObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
  }));
  const text = await response.Body?.transformToString();

  if (!text) {
    throw new Error(`Missing body for S3 object ${options.key}.`);
  }

  return JSON.parse(text) as T;
}

export async function listS3Keys(
  s3Client: S3ClientLike,
  options: {
    bucket: string;
    prefix: string;
  },
) {
  const keys: string[] = [];
  let continuationToken: string | undefined;

  do {
    const response = await s3Client.send(new ListObjectsV2Command({
      Bucket: options.bucket,
      Prefix: options.prefix,
      ContinuationToken: continuationToken,
    }));

    for (const item of response.Contents ?? []) {
      if (item.Key) {
        keys.push(item.Key);
      }
    }

    continuationToken = response.NextContinuationToken;
  } while (continuationToken);

  return keys;
}

export async function deleteS3Object(
  s3Client: S3ClientLike,
  options: {
    bucket: string;
    key: string;
  },
) {
  await s3Client.send(new DeleteObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
  }));
}

export async function copyS3Object(
  s3Client: S3ClientLike,
  options: {
    bucket: string;
    fromKey: string;
    toKey: string;
  },
) {
  const encodedSource = `${options.bucket}/${options.fromKey.split("/").map(encodeURIComponent).join("/")}`;

  await s3Client.send(new CopyObjectCommand({
    Bucket: options.bucket,
    CopySource: encodedSource,
    Key: options.toKey,
    ContentType: "application/json",
    MetadataDirective: "COPY",
  }));
}

function isMissingBucketError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const code = (error as Error & {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  });

  return code.name === "NotFound"
    || code.name === "NoSuchBucket"
    || code.Code === "NoSuchBucket"
    || code.$metadata?.httpStatusCode === 404;
}


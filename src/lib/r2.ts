import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getRequiredEnv } from "@/lib/env";

export function getR2Config() {
  const bucket = getRequiredEnv("R2_BUCKET");
  const accessKeyId = getRequiredEnv("R2_ACCESS_KEY_ID");
  const secretAccessKey = getRequiredEnv("R2_SECRET_ACCESS_KEY");
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const explicitEndpoint = process.env.R2_ENDPOINT?.trim();
  const endpoint =
    explicitEndpoint ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");

  if (!endpoint) {
    throw new Error("Missing R2_ENDPOINT or R2_ACCOUNT_ID environment variable.");
  }

  const publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.trim() || undefined;

  return { region: "auto", bucket, endpoint, accessKeyId, secretAccessKey, publicBaseUrl };
}

let r2ClientSingleton: S3Client | null = null;

export function getR2Client() {
  if (r2ClientSingleton) return r2ClientSingleton;

  const config = getR2Config();
  r2ClientSingleton = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    forcePathStyle: true,
  });

  return r2ClientSingleton;
}

export async function uploadToR2(params: {
  key: string;
  body: Buffer;
  contentType: string;
  upsert?: boolean;
}) {
  const config = getR2Config();
  const client = getR2Client();

  const command = new PutObjectCommand({
    Bucket: config.bucket,
    Key: params.key,
    Body: params.body,
    ContentType: params.contentType,
    ...(params.upsert ? {} : { IfNoneMatch: "*" }),
  });

  return client.send(command);
}

export async function createR2SignedGetUrl(key: string, expiresIn = 300) {
  const config = getR2Config();
  const client = getR2Client();
  const command = new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
  });

  return getSignedUrl(client as any, command as any, { expiresIn });
}

export async function deleteFromR2(key: string) {
  const config = getR2Config();
  const client = getR2Client();
  const command = new DeleteObjectCommand({
    Bucket: config.bucket,
    Key: key,
  });
  return client.send(command);
}

export function resolveR2PublicUrl(key: string): string | null {
  const config = getR2Config();
  if (!config.publicBaseUrl) return null;
  return `${config.publicBaseUrl.replace(/\/$/, "")}/${key.replace(/^\/+/, "")}`;
}

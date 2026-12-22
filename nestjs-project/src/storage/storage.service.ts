import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import { MultipartUploadRejectedError } from './storage.errors';

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface PresignGetObjectOptions {
  /** Sign with the client-reachable endpoint (true) or the internal Compose endpoint (false). */
  public: boolean;
  expiresIn: number;
  contentType?: string;
  contentDisposition?: string;
}

const HTTP_NOT_FOUND = 404;
export const NO_SUCH_UPLOAD = 'NoSuchUpload';

/**
 * Single entry point to the object storage (S3 API; MinIO in development).
 * `internalClient` talks to the storage from inside the Compose network;
 * `publicClient` only signs URLs that are handed to clients outside it
 * (SigV4 signs the host, so each URL must be signed for the host that will use it).
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly internalClient: S3Client;
  private readonly publicClient: S3Client;
  private readonly bucket: string;

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    const credentials = {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    };
    this.internalClient = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      credentials,
      forcePathStyle: true,
    });
    this.publicClient = new S3Client({
      endpoint: config.publicEndpoint,
      region: config.region,
      credentials,
      forcePathStyle: true,
    });
    this.bucket = config.bucket;
  }

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
      );
    } catch (err) {
      if (!this.isNotFound(err)) throw err;
      await this.internalClient.send(
        new CreateBucketCommand({ Bucket: this.bucket }),
      );
    }
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const result = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!result.UploadId) {
      throw new Error(`Storage returned no UploadId for ${key}`);
    }
    return result.UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: this.config.uploadPartUrlExpirationSeconds },
    );
  }

  /** @throws MultipartUploadRejectedError when the storage refuses the parts or the upload id (4xx). */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    try {
      await this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: [...parts]
              .sort((a, b) => a.partNumber - b.partNumber)
              .map((part) => ({
                PartNumber: part.partNumber,
                ETag: part.etag,
              })),
          },
        }),
      );
    } catch (err) {
      if (this.isClientError(err)) {
        throw new MultipartUploadRejectedError(err.name, err.message);
      }
      throw err;
    }
  }

  /** Size in bytes, or `null` when the object does not exist. */
  async findObjectSize(key: string): Promise<number | null> {
    try {
      return await this.getObjectSize(key);
    } catch (err) {
      if (this.isNotFound(err)) return null;
      throw err;
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.internalClient.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  async getObjectSize(key: string): Promise<number> {
    const result = await this.internalClient.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return result.ContentLength ?? 0;
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async presignGetObject(
    key: string,
    options: PresignGetObjectOptions,
  ): Promise<string> {
    const client = options.public ? this.publicClient : this.internalClient;
    return getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options.contentType,
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: options.expiresIn },
    );
  }

  private isClientError(err: unknown): err is S3ServiceException {
    const status =
      err instanceof S3ServiceException ? err.$metadata.httpStatusCode : 0;
    return status !== undefined && status >= 400 && status < 500;
  }

  private isNotFound(err: unknown): boolean {
    return (
      err instanceof S3ServiceException &&
      err.$metadata.httpStatusCode === HTTP_NOT_FOUND
    );
  }
}

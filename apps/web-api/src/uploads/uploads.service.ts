import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import { FileUploadService } from '../utils/file-upload/file-upload.service';
import { AwsService } from '../utils/aws/aws.service';
import { UploadKind, UploadScopeType, UploadStatus } from '@prisma/client';
import * as crypto from 'crypto';
import cuid from 'cuid';

const SLIDE_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const ACTIVE_CONTENT_MIMES =
  /^(text\/(html|xml|xsl|(x-)?(javascript|ecmascript))|image\/svg|application\/(xhtml|xml|(x-)?(javascript|ecmascript)))|\+xml\b/i;
const ACTIVE_CONTENT_EXT = /\.(html?|shtml|phtml|mhtml|xhtml|svgz?|xml|xslt?|js|mjs)$/i;

const LIMITS = {
  IMAGE: 25 * 1024 * 1024, // 25MB
  SLIDE: 25 * 1024 * 1024, // 25MB
  VIDEO: 500 * 1024 * 1024, // 500MB
  OTHER: 50 * 1024 * 1024,
};

function checksumSha256(buf: Buffer) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

type Disposition = 'inline' | 'attachment';

@Injectable()
export class UploadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileUploadService,
    private readonly awsService: AwsService
  ) {}

  // Basic mime validation by kind
  private validateMimeByKind(kind: UploadKind, mime: string, filename = '') {
    if (kind === 'SLIDE' && !SLIDE_MIMES.has(mime)) {
      throw new BadRequestException('Invalid slide type. Allowed: pdf, jpg, png, webp');
    }
    if (kind === 'VIDEO' && !VIDEO_MIMES.has(mime)) {
      throw new BadRequestException('Invalid video type. Allowed: mp4, webm, mov');
    }
    if (kind === 'IMAGE' && !IMAGE_MIMES.has(mime)) {
      throw new BadRequestException('Invalid image type. Allowed: jpg, png, webp');
    }
    // OTHER — any type except active content, which the public bucket would serve from our origin
    if (kind === 'OTHER' && (ACTIVE_CONTENT_MIMES.test(mime) || ACTIVE_CONTENT_EXT.test(filename))) {
      throw new BadRequestException('This file type is not allowed');
    }
  }

  private validateSize(kind: UploadKind, size: number) {
    const max = LIMITS[kind] ?? LIMITS.OTHER;
    if (size > max) {
      throw new BadRequestException(`File too large. Max for ${kind} is ${Math.round(max / 1024 / 1024)}MB`);
    }
  }

  // Builds public S3 URL (assuming bucket is public)
  private buildS3Url(bucket: string, key: string): string {
    const domain = process.env.AWS_S3_DOMAIN ?? `s3.${process.env.AWS_REGION}.amazonaws.com`;
    return `https://${bucket}.${domain}/${key}`;
  }

  private isHlsEnabled(): boolean {
    return String(process.env.IS_HLS_ENABLED || '').toLowerCase() === 'true';
  }

  private buildPublicUrl(bucket: string, key: string): string {
    const cdnBase = (process.env.UPLOAD_CDN_BASE_URL || '').replace(/\/+$/, '');
    const uploadBucket = process.env.AWS_S3_UPLOAD_BUCKET_NAME || process.env.AWS_S3_BUCKET_NAME;

    if (cdnBase && uploadBucket && bucket === uploadBucket) {
      return `${cdnBase}/${key}`;
    }

    return this.buildS3Url(bucket, key);
  }

  private buildStreamUrl(kind: UploadKind, keyOrPath?: string | null): string | null {
    if (!this.isHlsEnabled()) return null;
    if (kind !== 'VIDEO') return null;
    if (!keyOrPath) return null;
    if (!/\.mp4$/i.test(keyOrPath)) return null;

    const cdnBase = (process.env.UPLOAD_CDN_BASE_URL || '').replace(/\/+$/, '');
    if (!cdnBase) return null;

    const hlsKey = keyOrPath
      .replace(/^uploads\//, 'hls/uploads/')
      .replace(/\.mp4$/i, '.m3u8');

    return `${cdnBase}/${hlsKey}`;
  }

  // Builds the persistent app URL (does not expire).
  private buildAppUrl(uid: string, mode: Disposition = 'inline') {
    const base = process.env.APP_BASE_URL?.replace(/\/+$/, '') || '';
    return `${base}/v1/uploads/u/${uid}/${mode}`;
  }

  // Creates Upload row and stores a persistent app URL in DB (no pre-signed URLs needed for public bucket).
  async uploadGeneric(params: {
    file: Express.Multer.File;
    kind: UploadKind;
    scopeType?: UploadScopeType;
    scopeUid?: string | null;
    uploaderUid?: string | null;
  }) {
    const { file, kind } = params;
    if (!file) throw new BadRequestException('file is required');
    this.validateMimeByKind(kind, file.mimetype, file.originalname);
    this.validateSize(kind, file.size);

    const checksum = checksumSha256(file.buffer);

    // Store file; since bucket is public, no signing is required.
    const { keyOrPath, bucket: usedBucket } = await this.files.storeOneAndGetSecureUrl(file, {
      prefix: `uploads/${(params.scopeType || 'NONE').toLowerCase()}/${
        params.scopeUid ?? 'none'
      }/${kind.toLowerCase()}`,
      signed: true,
    });

    // Pre-generate uid so we can build the app URL before DB write
    const uid = cuid();

    // Non-expiring app URL
    const publicUrl =
      usedBucket && keyOrPath ? this.buildPublicUrl(usedBucket, keyOrPath) : this.buildAppUrl(uid);

    const streamUrl = this.buildStreamUrl(kind, keyOrPath);

    const created = await this.prisma.upload.create({
      data: {
        uid,
        storage: 'S3',
        kind,
        status: 'READY',
        scopeType: params.scopeType ?? 'NONE',
        scopeUid: params.scopeUid ?? null,
        uploaderUid: params.uploaderUid ?? null,
        bucket: usedBucket ?? null,
        key: keyOrPath ?? null,
        cid: null,
        url: publicUrl,
        streamUrl,
        filename: file.originalname,
        mimetype: file.mimetype,
        size: file.size,
        checksum,
      },
    });

    return created;
  }

  // Returns an Upload row from DB as-is (no fresh-link generation).
  async getOne(uid: string) {
    const row = await this.prisma.upload.findUnique({ where: { uid } });
    if (!row) throw new BadRequestException('Upload not found');
    return row;
  }

  async createPendingUpload(params: {
    kind: UploadKind;
    scopeType?: UploadScopeType;
    scopeUid?: string | null;
    uploaderUid?: string | null;
    filename: string;
    mimetype: string;
    size: number;
    bucket?: string;
    key?: string;
  }) {
    const uid = cuid();

    const created = await this.prisma.upload.create({
      data: {
        uid,
        storage: 'S3',
        kind: params.kind,
        status: UploadStatus.PROCESSING,
        scopeType: params.scopeType ?? 'NONE',
        scopeUid: params.scopeUid ?? null,
        uploaderUid: params.uploaderUid ?? null,
        bucket: params.bucket ?? null,
        key: params.key ?? null,
        cid: null,
        url: '', // Will be set when confirmed
        filename: params.filename,
        mimetype: params.mimetype,
        size: params.size,
        checksum: '', // Will be set when confirmed
      },
    });

    return created;
  }

  async confirmUpload(uid: string, actualSize?: number) {
    const upload = await this.prisma.upload.findUnique({
      where: { uid },
    });

    if (!upload) {
      throw new BadRequestException('Upload not found');
    }

    if (upload.status !== UploadStatus.PROCESSING) {
      throw new BadRequestException('Upload is not in PENDING status');
    }

    if (!upload.bucket || !upload.key) {
      throw new BadRequestException('Upload missing S3 bucket or key');
    }

    const exists = await this.awsService.checkObjectExists(upload.bucket, upload.key);
    if (!exists) {
      throw new BadRequestException('S3 object not found');
    }

    const publicUrl = this.buildPublicUrl(upload.bucket, upload.key);
    const streamUrl = this.buildStreamUrl(upload.kind, upload.key);

    const updated = await this.prisma.upload.update({
      where: { uid },
      data: {
        status: 'READY',
        url: publicUrl,
        streamUrl,
        size: actualSize ?? upload.size,
      },
    });

    return updated;
  }
}
/* eslint-disable prettier/prettier */
import { Injectable } from '@nestjs/common';
import AWS from 'aws-sdk';
import MailComposer from 'nodemailer/lib/mail-composer';
import * as fs from 'fs';
import Handlebars from 'handlebars';
import { ensureMemberServicesFrom, memberServicesFromAddress } from '../email/member-services-from';

const CONFIG = {
  region: process.env.AWS_REGION,
};

@Injectable()
export class AwsService {
  isEmailServiceEnabled() {
    return process.env.IS_EMAIL_ENABLED?.toLowerCase() === 'true';
  }
  async sendEmail(templateName, includeAdmins, toAddresses, data) {
    try {
      if (!this.isEmailServiceEnabled()) return null;
      const AWS_SES = new AWS.SES(CONFIG);
      const adminEmailIdsFromEnv = process.env.SES_ADMIN_EMAIL_IDS;
      const adminEmailIds = adminEmailIdsFromEnv?.split('|') ?? [];
      const additionalEmailIds = includeAdmins ? [...adminEmailIds] : [];
      const sourceEmail = process.env.SES_SOURCE_EMAIL?.trim();
      const params: any = {
        Source: sourceEmail ? memberServicesFromAddress(sourceEmail) : process.env.SES_SOURCE_EMAIL,
        Destination: {
          ToAddresses: [...toAddresses, ...additionalEmailIds],
        },
        Template: templateName /* required */,
        TemplateData: JSON.stringify({ ...data }) /* required */,
      };
      const promiseData = AWS_SES.sendTemplatedEmail(params).promise();
      await promiseData;
    } catch (e) {
      console.error(e);
    }
  }

  async sendEmailWithTemplate(
    templateName: string,
    data,
    textTemplate: string,
    subject: string,
    fromAddress: string,
    toAddresses: string[],
    ccAddresses: string[],
    replyTo?: string,
    isEmailEnabled = this.isEmailServiceEnabled()
  ) {
    if (!isEmailEnabled) return null;
    const emailTemplate = fs.readFileSync(templateName, 'utf-8');
    Handlebars.registerHelper('eq', (valueOne, valueTwo) => {
      return valueOne === valueTwo;
    });
    Handlebars.registerHelper('and', function (...args) {
      return args.every(Boolean);
    });
    const template = Handlebars.compile(emailTemplate);
    const renderedHtml = template(data);
    const AWS_SES = new AWS.SES(CONFIG);
    const mailOptions = {
      from: ensureMemberServicesFrom(fromAddress),
      to: toAddresses,
      cc: ccAddresses,
      subject: subject,
      html: renderedHtml,
      text: textTemplate,
      replyTo: replyTo,
    };
    const mail = new MailComposer(mailOptions);
    // Compose the email with attachment
    const rawMessage: any = await new Promise((resolve, reject) => {
      mail.compile().build((err, rawMessage) => {
        if (err) {
          reject(err);
        } else {
          resolve(rawMessage);
        }
      });
    });
    const encodedMessage = Buffer.from(rawMessage).toString();
    const params = {
      Destinations: [...toAddresses, ...ccAddresses],
      RawMessage: {
        Data: encodedMessage,
      },
    };
    // Send the email with attachment using RawMessage
    return await AWS_SES.sendRawEmail(params).promise();
  }

  /**
   * Sends already-rendered HTML and text through SES (LAB-2846). Same raw-message path and the same
   * IS_EMAIL_ENABLED guard as `sendEmailWithTemplate`, for callers that render their own markup.
   * Returns null without sending when email is disabled.
   */
  async sendHtmlEmail(args: {
    from: string;
    to: string[];
    subject: string;
    html: string;
    text: string;
    cc?: string[];
    bcc?: string[];
    replyTo?: string;
    /** Extra MIME headers, e.g. `List-Unsubscribe` (LAB-3506). Left out when not given, so other mail is unchanged. */
    headers?: Record<string, string>;
    /** SDK retries; 0 for an email that must never go out twice. Left out: the SDK default (3). */
    maxRetries?: number;
  }) {
    if (!this.isEmailServiceEnabled()) return null;
    const cc = args.cc ?? [];
    const bcc = args.bcc ?? [];
    // BCC stays off the MIME headers. SES delivers it through Destinations, so To and Cc do not see it.
    const mail = new MailComposer({
      from: ensureMemberServicesFrom(args.from),
      to: args.to,
      cc,
      subject: args.subject,
      html: args.html,
      text: args.text,
      replyTo: args.replyTo,
      ...(args.headers ? { headers: args.headers } : {}),
    });
    const rawMessage = await new Promise<Buffer>((resolve, reject) => {
      mail.compile().build((err, message) => (err ? reject(err) : resolve(message)));
    });
    const AWS_SES = new AWS.SES(args.maxRetries === undefined ? CONFIG : { ...CONFIG, maxRetries: args.maxRetries });
    return await AWS_SES.sendRawEmail({
      Destinations: [...args.to, ...cc, ...bcc],
      RawMessage: { Data: rawMessage.toString() },
    }).promise();
  }

  async uploadFileToS3(file, bucketName, fileName: string) {
    if (process.env.ENVIRONMENT === 'development' && (!bucketName || !CONFIG.region)) {
      return {
        Location: '',
      };
    }
    const s3 = new AWS.S3(CONFIG);
    const params = {
      Bucket: bucketName,
      Key: fileName,
      Body: file.buffer,
      ContentType: file.mimetype,
    };
    return await s3.upload(params).promise();
  }

  async getPresignedGetUrl(bucket?: string, key?: string, expiresInSeconds = 3600) {
    const s3 = new AWS.S3(CONFIG);
    return s3.getSignedUrl('getObject', { Bucket: bucket, Key: key, Expires: expiresInSeconds });
  }

  async getSignedGetUrl(
    bucket: string,
    key: string,
    ttlSec: number,
    opts?: { disposition?: 'inline' | 'attachment'; filename?: string; contentType?: string }
  ) {
    const s3 = new AWS.S3(CONFIG);
    return s3.getSignedUrlPromise('getObject', {
      Bucket: bucket,
      Key: key,
      Expires: ttlSec,
      ResponseContentDisposition: opts?.disposition
        ? `${opts.disposition}; filename="${encodeURIComponent(opts.filename || key.split('/').pop()!)}"`
        : undefined,
      ResponseContentType: opts?.contentType,
    });
  }

  async getObjectBuffer(bucket: string, key: string): Promise<Buffer | null> {
    const s3 = new AWS.S3(CONFIG);
    try {
      const result = await s3.getObject({ Bucket: bucket, Key: key }).promise();
      if (!result.Body) return null;
      if (Buffer.isBuffer(result.Body)) return result.Body;
      if (result.Body instanceof Uint8Array) return Buffer.from(result.Body);
      if (typeof result.Body === 'string') return Buffer.from(result.Body, 'binary');
      return Buffer.from(result.Body as any);
    } catch (error) {
      if (error.statusCode === 404 || error.code === 'NoSuchKey') return null;
      throw error;
    }
  }

  async generatePresignedPutUrl(bucket: string, key: string, contentType: string, expiresInSeconds = 900) {
    const s3 = new AWS.S3(CONFIG);
    return s3.getSignedUrlPromise('putObject', {
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
      Expires: expiresInSeconds,
    });
  }

  async checkObjectExists(bucket: string, key: string): Promise<boolean> {
    try {
      const s3 = new AWS.S3(CONFIG);
      await s3.headObject({ Bucket: bucket, Key: key }).promise();
      return true;
    } catch (error) {
      if (error.statusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  async deleteObjectFromS3(bucketName: string, key: string) {
    if (process.env.ENVIRONMENT === 'development' && (!bucketName || !CONFIG.region)) {
      return;
    }
    const s3 = new AWS.S3(CONFIG);
    await s3.deleteObject({ Bucket: bucketName, Key: key }).promise();
  }

  /**
   * Updates an record in DynamoDB table
   *
   * @param params - DynamoDB update parameters
   * @returns Promise with the update result
   */
  async updateRecordInDynamoDB(params: AWS.DynamoDB.DocumentClient.UpdateItemInput): Promise<any> {
    if (!params.TableName) {
      throw new Error('DynamoDB table name is required');
    }
    const dynamoDb = new AWS.DynamoDB.DocumentClient(CONFIG);
    return await dynamoDb.update(params).promise();
  }
}

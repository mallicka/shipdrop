import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';

const VIEWER_REQUEST_FUNCTION = `
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.endsWith('/')) {
    request.uri = uri + 'index.html';
    return request;
  }
  var sitesMatch = /^\\/sites\\/([^/]+)(?:\\/(.*))?$/.exec(uri);
  if (sitesMatch) {
    var slug = sitesMatch[1];
    var rest = sitesMatch[2] || '';
    if (rest === '') {
      request.uri = '/sites/' + slug + '/index.html';
      return request;
    }
    var lastSegment = rest.split('/').pop() || '';
    if (lastSegment.indexOf('.') === -1) {
      request.uri = '/sites/' + slug + '/index.html';
    }
    return request;
  }
  var lastSegment = uri.split('/').pop() || '';
  if (lastSegment.indexOf('.') === -1) {
    request.uri = uri + '/index.html';
  }
  return request;
}
`;

export class ShipDropStack extends cdk.Stack {
  public readonly bucket: s3.Bucket;
  public readonly distribution: cloudfront.Distribution;
  public readonly deployerUser: iam.User;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 1. Private S3 bucket with CORS for browser-side access.
    this.bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      cors: [
        {
          allowedMethods: [
            s3.HttpMethods.GET,
            s3.HttpMethods.PUT,
            s3.HttpMethods.POST,
            s3.HttpMethods.DELETE,
            s3.HttpMethods.HEAD,
          ],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3000,
        },
      ],
    });

    // 2. CloudFront Function (viewer-request) that rewrites directory and
    //    extensionless paths to index.html.
    const viewerRequestFunction = new cloudfront.Function(
      this,
      'ViewerRequestFunction',
      {
        code: cloudfront.FunctionCode.fromInline(VIEWER_REQUEST_FUNCTION),
        runtime: cloudfront.FunctionRuntime.JS_2_0,
        comment:
          'Rewrite /sites/<slug>, /sites/<slug>/, directories and extensionless paths to index.html',
      }
    );

    // 3. CloudFront distribution using OAC to access the private bucket.
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: 'ShipDrop static site distribution',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: viewerRequestFunction,
          },
        ],
      },
    });

    // 4. Scoped IAM user with least-privilege access for ShipDrop deploys.
    this.deployerUser = new iam.User(this, 'DeployerUser', {
      userName: 'shipdrop-deployer',
    });
    this.deployerUser.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucket'],
        resources: [this.bucket.bucketArn],
      })
    );
    this.deployerUser.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
        resources: [`${this.bucket.bucketArn}/*`],
      })
    );

    // 5. Outputs consumed by the ShipDrop UI profile form.
    new cdk.CfnOutput(this, 'BucketName', {
      value: this.bucket.bucketName,
      description: 'S3 bucket for ShipDrop sites',
    });
    new cdk.CfnOutput(this, 'CloudFrontDomainName', {
      value: this.distribution.distributionDomainName,
      description: 'CloudFront distribution domain name',
    });
    new cdk.CfnOutput(this, 'CloudFrontUrl', {
      value: `https://${this.distribution.distributionDomainName}`,
      description: 'Public CloudFront base URL (use as Public Base URL)',
    });
    new cdk.CfnOutput(this, 'Region', {
      value: this.region,
      description: 'Region of the ShipDrop bucket',
    });
    new cdk.CfnOutput(this, 'DeployUserName', {
      value: this.deployerUser.userName,
      description: 'IAM user name for ShipDrop deployments',
    });
  }
}

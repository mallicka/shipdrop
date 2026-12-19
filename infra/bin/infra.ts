#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { ShipDropStack } from '../lib/shipdrop-stack';

const app = new cdk.App();

new ShipDropStack(app, 'ShipDropStack', {
  description: 'ShipDrop self-hosted static site publishing infrastructure',
});

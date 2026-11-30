import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { protectionRuleSchema } from '../../packages/contracts/index.ts';
import { reviewDigest, validateProtectionRule } from '../../packages/adjudication/protection-rules.ts';

const { values } = parseArgs({ options: { candidate: { type: 'string' }, reviewer: { type: 'string' }, output: { type: 'string' } } });
if (!values.candidate || !values.reviewer?.trim() || !values.output) {
  throw new Error('Specify a reviewed candidate JSON, reviewer name, and output path.');
}
const rule = protectionRuleSchema.parse(JSON.parse(readFileSync(values.candidate, 'utf8')));
validateProtectionRule(rule);
writeFileSync(values.output, JSON.stringify({ rule, review: { reviewer: values.reviewer, digest: reviewDigest(rule) } }, null, 2) + '\n', { mode: 0o600 });

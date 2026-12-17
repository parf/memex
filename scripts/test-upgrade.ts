// Offline backup upgrade check: `bun run test:upgrade <backup file>`.
// Restores the backup in memory, runs this checkout's migrations, and verifies no existing table lost or changed rows.
import { checkUpgradeFile, formatUpgradeReport } from '../src/storage/upgrade.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: bun run test:upgrade <backup file>');
  process.exit(1);
}

const result = await checkUpgradeFile(file);
const report = formatUpgradeReport(result);
if (result.ok) {
  console.log(report);
  process.exit(0);
} else {
  console.error(report);
  process.exit(1);
}

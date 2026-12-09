import { DEFAULT_LABELS } from '../models/instructions.js';

export function knownCategories(): string[] { return Object.keys(DEFAULT_LABELS.category); }

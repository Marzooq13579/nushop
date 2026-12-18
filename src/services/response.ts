import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { search } from './search.ts';
import type { Query } from '../schemas/query.ts';

const schema = z.strictObject({
  persona: z.enum(['warm_helpful', 'brisk_minimal']).default('warm_helpful'),
  language: z.enum(['en', 'hi', 'hinglish']).default('en'),
  verbosity: z.enum(['terse', 'normal', 'detailed']).default('normal'),
  max_results: z.number().int().min(1).max(100).default(3),
  currency: z.literal('INR').default('INR'),
  show_reasoning: z.boolean().default(true),
});
/**
 * Parse YAML and validate settings at startup so invalid options fail early and unspecified
 * settings get defaults.
 * Unknown keys are rejected, so a misspelled setting cannot silently fall back to its default.
 *
 * @example
 * Input: "language: hi\nmax_results: 2"
 * Output: { language: "hi", max_results: 2, persona: "warm_helpful", verbosity: "normal",
 *   currency: "INR", show_reasoning: true }
 *
 * @example
 * Input: "max_results: 0"
 * Output: Throws ZodError because at least one result is required
 */
export function parseConfig(source: string) {
  return schema.parse(parse(source, { maxAliasCount: 0 }) ?? {});
}
export const config = parseConfig(
  readFileSync(new URL('../../assistant_config.yaml', import.meta.url), 'utf8'),
);

/**
 * Run search and format its outcome for the selected persona, language and verbosity. Grouping
 * selects product cards while total still counts matching variants.
 * For a verified help answer, the localized summary appears above the original policy text and
 * links.
 *
 * The result status selects the message fragments. Verbosity takes one, two or three fragments
 * and the warm persona adds an introduction.
 *
 * The UI can render the summary and passages separately. Plain-text clients can use the combined
 * message, including a support link when available.
 *
 * @example
 * Input: query = { intent: "product_search", hard: [white, shirt, sizeXL], ... }, grouped =
 *   true (names represent clauses)
 * Output: { status: "matched", total: 3, results: [{ matchingSkus: ["NE-SH-WHI-XL-531"], ... },
 *   ...], summary: "...", ... }
 *
 * @example
 * Input: query = { intent: "help", message: "Where is my order?", support: { parts: [] },
 *   unresolved: [], ... }
 * Output: { status: "abstained", total: 0, citations: [], contact:
 *   "https://nushop.in/help/contact", ... }
 */
export function respond(query: Query, grouped = false, settings = config) {
  const result = search(query, undefined, grouped ? 'products' : undefined, settings.max_results);
  const { status, total } = result;
  const { persona, language, verbosity } = settings;
  /**
   * Select a local translation so changing language leaves prices, stock and policy quotes
   * untouched.
   * The language comes from the current settings, so each call only needs the three versions of
   * the same phrase.
   *
   * @example
   * Input: language = "hinglish", t("Yes", "हाँ", "Haan")
   * Output: "Haan"
   *
   * @example
   * Input: language = "en", t("Yes", "हाँ", "Haan")
   * Output: "Yes"
   */
  const t = (en: string, hi: string, mix: string) => ({ en, hi, hinglish: mix })[language];
  const field = 'field' in result ? result.field : query.reference || query.unresolved.join(', ');
  const subject = field || t('which item you mean', 'कौन सा उत्पाद चाहिए', 'kaunsa item chahiye');
  const terse = verbosity === 'terse';
  const detailed = verbosity === 'detailed';
  const warm = persona === 'warm_helpful';
  const count = t(
    `${total} matching variant${total === 1 ? '' : 's'}.`,
    `मेल खाने वाले विकल्प: ${total}`,
    `${total} matching variants mile`,
  );
  const messages: Record<string, [string, string, string]> = {
    matched: [
      count,
      t('Available in stock.', 'स्टॉक में उपलब्ध।', 'Stock mein available hain.'),
      t(
        'Every required filter applies to the same variant.',
        'हर ज़रूरी शर्त उसी विकल्प पर लागू होती है।',
        'Saare required filters ek hi variant par apply hote hain.',
      ),
    ],
    empty: [
      t('No exact match.', 'कोई सटीक मेल नहीं मिला।', 'Exact match nahi mila.'),
      t(
        'No in-stock variant meets every requirement.',
        'स्टॉक में कोई विकल्प सभी शर्तें पूरी नहीं करता।',
        'Stock mein koi variant saari conditions match nahi karta.',
      ),
      result.alternatives.length
        ? t(
            'Each close match changes one requirement.',
            'हर नज़दीकी विकल्प में एक शर्त बदली है।',
            'Har close match mein ek condition alag hai.',
          )
        : t('Try relaxing a filter.', 'कोई एक शर्त हटाकर देखें।', 'Ek filter hata kar dekhein.'),
    ],
    answered: [
      t('Store policy', 'स्टोर की नीति', 'Store ki policy'),
      t('From the help centre.', 'सहायता केंद्र से।', 'Help centre se.'),
      t(
        'See the linked sources for the original wording.',
        'मूल जानकारी के लिए दिए गए लिंक देखें।',
        'Original details ke liye source links dekhein.',
      ),
    ],
    abstained: [
      t('Unable to verify.', 'पुष्टि नहीं हो सकी।', 'Verify nahi ho paya.'),
      t(
        'The current articles do not confirm this.',
        'मौजूदा लेखों में इसकी पुष्टि नहीं है।',
        'Current articles mein confirmation nahi hai.',
      ),
      t(
        'Support may be able to help.',
        'सहायता टीम से पूछ सकते हैं।',
        'Support team se pooch sakte hain.',
      ),
    ],
    clarify: [
      t('Please clarify', 'कृपया स्पष्ट करें', 'Please batayein') + ' — ' + subject + '?',
      t('I need more information.', 'थोड़ी और जानकारी चाहिए।', 'Thodi aur detail chahiye.'),
      t(
        'Include the item and any relevant measurements.',
        'उत्पाद और ज़रूरी माप बताएं।',
        'Item aur relevant measurements batayein.',
      ),
    ],
    unsupported: [
      t('Cannot verify', 'पुष्टि नहीं हो सकी', 'Verify nahi kar sakte') + ' — ' + subject + '.',
      t('Check the values or units.', 'मान या इकाई जाँचें।', 'Value ya unit check karein.'),
      t('Try a different description.', 'दूसरे शब्दों में बताएं।', 'Doosre words mein batayein.'),
    ],
    out_of_scope: [
      t(
        'Clothing and store policies only.',
        'केवल कपड़े और स्टोर की नीतियाँ।',
        'Sirf clothing aur store policies.',
      ),
      t(
        'Try a shopping question.',
        'खरीदारी से जुड़ा सवाल पूछें।',
        'Shopping ka sawaal poochhein.',
      ),
      t(
        'For example, ask about a size or returns.',
        'जैसे साइज़ या वापसी के बारे में पूछें।',
        'Jaise size ya returns ke baare mein poochhein.',
      ),
    ],
  };
  const prefix = warm
    ? status === 'matched'
      ? t('Good news!', 'अच्छी खबर!', 'Achhi khabar!')
      : status === 'answered'
        ? t('Happy to help!', 'ज़रूर!', 'Zaroor!')
        : status === 'clarify'
          ? t('Let’s narrow it down.', 'थोड़ा और समझते हैं।', 'Thoda aur samajhte hain.')
          : t('Sorry,', 'माफ़ कीजिए,', 'Sorry,')
    : '';
  const summary = [prefix, ...messages[status].slice(0, terse ? 1 : detailed ? 3 : 2)]
    .filter(Boolean)
    .join(' ');
  const contact = 'contact' in result ? result.contact : undefined;
  const label = t('Contact support', 'सहायता टीम से संपर्क करें', 'Support se baat karein');
  const passages = status === 'answered' ? result.message?.split('\n') : undefined;
  const message =
    status === 'answered'
      ? summary + '\n' + result.message
      : summary + (contact ? ' [' + label + '](' + contact + ')' : '');
  return {
    ...result,
    message,
    summary,
    passages,
    contact,
    contactLabel: contact ? label : undefined,
    settings,
  };
}

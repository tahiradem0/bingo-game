// Amharic wording for automated payment and account alerts sent to players.
// The receipt checker returns technical English reasons; this maps the known
// ones to short, gentle Amharic messages. Unknown reasons fall back to a
// general message so no raw technical text reaches the player.

const RULES: Array<{ pattern: RegExp; text: string }> = [
  { pattern: /not complete yet/i, text: 'ይህ ክፍያ ገና አልተጠናቀቀም።' },
  { pattern: /does not show the payment status/i, text: 'ደረሰቡ የክፍያ ሁኔታውን አያሳይም።' },
  { pattern: /different transaction/i, text: 'ይህ ደረሰብ ለሌላ ግብይት ነው።' },
  { pattern: /different account/i, text: 'ይህ ደረሰብ ወደ ሌላ አካውንት የተከፈለ ነው።' },
  { pattern: /holder name/i, text: 'ይህ ደረሰብ የተለያየ ባለቤት ስም ያሳያል።' },
  { pattern: /different phone/i, text: 'ይህ ክፍያ በተለያየ ስልክ ቁጥር ተፈጽሟል።' },
  { pattern: /in the future/i, text: 'የደረሰቡ ቀን ወደፊት ነው።' },
  { pattern: /older than/i, text: 'ይህ ደረሰብ ከተፈቀደው ጊዜ በላይ አርጅቷል።' },
  { pattern: /shows more|amount is .* entered/i, text: 'የደረሰቡ መጠን ከገባችሁት መጠን ያነሰ ነው።' },
  { pattern: /does not show the amount/i, text: 'ደረሰቡ የክፍያ መጠኑን አያሳይም።' },
  { pattern: /does not show the receiving account/i, text: 'ደረሰቡ የተቀባይ አካውንት አያሳይም።' },
  { pattern: /does not show the receiver name/i, text: 'ደረሰቡ የተቀባይ ስም አያሳይም።' },
  { pattern: /does not show a valid payment date/i, text: 'ደረሰቡ ትክክለኛ የክፍያ ቀን አያሳይም።' },
  { pattern: /missing/i, text: 'አስፈላጊ የክፍያ መረጃ አልተገኘም።' },
  { pattern: /did not find|could not find|not find this/i, text: 'ይህ የግብይት ቁጥር አልተገኘም።' },
  { pattern: /could not be read|could not read|not readable|unreadable/i, text: 'ደረሰቡን ማንበብ አልተቻለም።' },
  { pattern: /could not be reached|returned|timed out|took too long|not available/i, text: 'ባንኩን ማግኘት አልተቻለም። አስተዳዳሪው ይመረምራል።' }
];

export function amharicReason(reason: unknown): string {
  const text = String(reason ?? '').trim();
  if (!text) return 'ክፍያው ሊረጋገጥ አልቻለም።';
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.text;
  }
  return 'ክፍያው ከዚህ ተቀማጭ ጋር አይዛመድም።';
}

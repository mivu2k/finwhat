import { I18nManager, Platform } from 'react-native';
import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type Lang = 'en' | 'ur';

const ur: Record<string, string> = {
  // channel screen
  'accounted for': 'حساب شدہ', 'reply': 'جواب', 'replies': 'جوابات', 'Receipt': 'رسید', 'Voice note': 'صوتی نوٹ', 'PDF receipt': 'پی ڈی ایف رسید',
  'You see only your own records here.': 'یہاں آپ صرف اپنے ریکارڈ دیکھتے ہیں۔', 'You see your own records and those of the people assigned to you.': 'آپ اپنے اور اپنے ذمہ لوگوں کے ریکارڈ دیکھتے ہیں۔',
  'Sub-channels': 'ذیلی چینل', 'fuel 2k yesterday cash': 'پیٹرول 2000 کل نقد', 'hotel 6500 card': 'ہوٹل 6500 کارڈ', 'tea 120 kal jazzcash': 'چائے 120 کل جاز کیش',
  'Drafts': 'مسودے', 'New sub-channel': 'نیا ذیلی چینل',
  'Today': 'آج', 'Yesterday': 'کل', 'Reports': 'رپورٹس', 'PDF and Excel for this channel': 'اس چینل کی پی ڈی ایف اور ایکسل',
  'Invites, limits, delegation': 'دعوت، حدیں، نمائندگی', 'Recurring expenses': 'بار بار کے اخراجات', 'Starts with the same members': 'انہی ارکان کے ساتھ',
  'Sort by time': 'وقت کے حساب سے', 'Sort by amount': 'رقم کے حساب سے', 'Newest next to the chat box': 'نیا سب سے نیچے', 'Largest next to the chat box': 'بڑی رقم سب سے نیچے',
  'Largest first': 'بڑی رقم پہلے', 'fuel 2k cash': 'پیٹرول 2000 نقد', 'chai 120 kal': 'چائے 120 کل',
  'Discard voice note': 'صوتی نوٹ حذف کریں', 'Send voice note': 'صوتی نوٹ بھیجیں', 'Say it, like "lunch 400"': 'بولیں، جیسے "lunch 400"',
  'Export PDF or Excel': 'پی ڈی ایف یا ایکسل', 'Export this expense': 'یہ خرچ ایکسپورٹ کریں',
  'waits on you': 'آپ کے منتظر', 'in review': 'جائزے میں', 'drafts need details': 'مسودوں میں تفصیل باقی', 'Show': 'دکھائیں',
  'waiting': 'منتظر', 'to pay': 'ادا کرنا ہے', 'Undo': 'واپس لیں',
  'Needs you': 'آپ کے لیے', 'To approve': 'منظوری کے لیے', 'Your drafts': 'آپ کے مسودے', 'Waiting': 'منتظر', 'To pay': 'ادائیگی باقی', 'Done': 'مکمل',
  'lunch 400, taxi 600': 'کھانا 400، ٹیکسی 600', 'Type an expense, like lunch 400': 'خرچ لکھیں، جیسے کھانا 400',
  'Needs details · tap to fill in': 'تفصیل باقی · بھرنے کے لیے ٹیپ کریں', 'Add amount': 'رقم ڈالیں',
  "Couldn't turn the voice note into text · open to try again": 'آواز کو متن میں نہیں بدلا جا سکا · دوبارہ کوشش کے لیے کھولیں',
  'Add how much, like "lunch 400".': 'رقم لکھیں، جیسے "کھانا 400"۔', 'Sending': 'بھیجا جا رہا ہے',
  'Open a form': 'فارم کھولیں', 'Expense': 'خرچ', 'One receipt or invoice, with as many lines as it has': 'ایک رسید یا بل، جتنی لائنیں ہوں',
  'Several at once': 'ایک ساتھ کئی', 'A spreadsheet: one row per expense': 'جدول: ہر خرچ کی ایک قطار', 'Advance': 'پیشگی',
  'Money given before it is spent': 'خرچ سے پہلے دی گئی رقم', 'Nothing is waiting on you': 'آپ کے لیے کچھ باقی نہیں',
  'Nothing here': 'یہاں کچھ نہیں', 'Clear the filter to see everything.': 'سب دیکھنے کے لیے فلٹر ہٹائیں۔',
  'Channels': 'چینلز', 'Search': 'تلاش', 'Dashboard': 'ڈیش بورڈ', 'Alerts': 'اطلاعات', 'Profile': 'پروفائل',
  'Sign in': 'سائن ان', 'Create account': 'اکاؤنٹ بنائیں', 'I have an account': 'میرا اکاؤنٹ ہے', 'Create an account': 'نیا اکاؤنٹ',
  'Email': 'ای میل', 'Password': 'پاس ورڈ', 'Full name': 'پورا نام', 'Record expenses like chat messages.': 'اخراجات چیٹ کی طرح درج کریں۔',
  'New channel': 'نیا چینل', 'Add': 'شامل کریں', 'New workspace': 'نیا ورک اسپیس', 'Create workspace': 'ورک اسپیس بنائیں',
  'Approval required': 'منظوری ضروری', 'Auto-approve': 'خودکار منظوری', 'Members': 'اراکین', 'Settings': 'ترتیبات',
  'Form': 'فارم', 'Voice': 'آواز', 'Photo': 'تصویر', 'No expenses yet.': 'ابھی کوئی خرچ نہیں۔',
  'What was it for?': 'کس لیے تھا؟', 'Amount': 'رقم', 'Currency': 'کرنسی', 'Date (YYYY-MM-DD)': 'تاریخ (YYYY-MM-DD)',
  'Vendor / payee': 'دکاندار / وصول کنندہ', 'Category': 'زمرہ', 'Payment method': 'ادائیگی کا طریقہ',
  'Project / cost-center tag': 'پروجیکٹ ٹیگ', 'Notes': 'نوٹس', 'Due date (optional)': 'آخری تاریخ (اختیاری)',
  'Create & submit': 'بنائیں اور جمع کرائیں', 'Save changes': 'تبدیلیاں محفوظ کریں', 'Save draft': 'ڈرافٹ محفوظ کریں',
  'Submit': 'جمع کرائیں', 'Start review': 'جائزہ شروع', 'Approve': 'منظور', 'Reject': 'مسترد', 'Ask for info': 'معلومات طلب',
  'Mark unpaid': 'غیر ادا شدہ', 'Mark paid': 'ادا شدہ', 'Close': 'بند کریں', 'Reopen': 'دوبارہ کھولیں', 'Edit': 'ترمیم',
  'Cancel edit': 'ترمیم منسوخ', 'Convert to form': 'فارم میں تبدیل کریں', 'Send': 'بھیجیں', 'Record payment': 'ادائیگی درج کریں',
  'Comment (also used as status-change note)': 'تبصرہ (اسٹیٹس نوٹ کے طور پر بھی)', 'Reply': 'جواب',
  'Draft': 'ڈرافٹ', 'Submitted': 'جمع شدہ', 'Under review': 'زیر جائزہ', 'Approved': 'منظور شدہ', 'Rejected': 'مسترد',
  'Needs info': 'معلومات درکار', 'Unpaid': 'غیر ادا شدہ', 'Paid': 'ادا شدہ', 'Closed': 'بند',
  'Total spent': 'کل خرچ', 'Pending approval': 'منظوری باقی', 'Pending / unpaid': 'باقی / غیر ادا شدہ',
  'By category': 'زمرے کے لحاظ سے', 'By member': 'رکن کے لحاظ سے', 'By month': 'ماہانہ', 'Export': 'برآمد', 'Receipts': 'رسیدیں',
  'From': 'سے', 'To': 'تک', 'Ledger': 'کھاتہ', 'Mark all read': 'سب پڑھ لیا', 'No notifications.': 'کوئی اطلاع نہیں۔',
  'My unpaid': 'میرے غیر ادا شدہ', 'Awaiting my approval': 'میری منظوری کے منتظر', 'Closed this month': 'اس ماہ بند',
  'Overdue': 'تاخیر شدہ', 'My drafts': 'میرے ڈرافٹ', 'Search vendors, notes, transcripts': 'دکاندار، نوٹس، ٹرانسکرپٹ تلاش کریں',
  'Language': 'زبان', 'Default currency (ISO code)': 'ڈیفالٹ کرنسی', 'Save': 'محفوظ کریں', 'Sign out': 'سائن آؤٹ',
  'Saved': 'محفوظ ہو گیا', 'Error': 'خرابی', 'Audit log': 'آڈٹ لاگ', 'Possible duplicate': 'ممکنہ ڈپلیکیٹ',
  'Submit anyway': 'پھر بھی جمع کرائیں', 'Cancel': 'منسوخ', 'Start recording': 'ریکارڈنگ شروع کریں', 'Stop & send': 'روکیں اور بھیجیں',
  'Recording…': 'ریکارڈنگ…', 'Camera': 'کیمرہ', 'Gallery': 'گیلری', 'PDF / file': 'پی ڈی ایف / فائل',
  'Offline: will sync when back online': 'آف لائن: انٹرنیٹ آنے پر بھیجا جائے گا', 'Exchange rate to': 'شرح تبادلہ بنام',
  'Low confidence: please check': 'کم یقین: براہ کرم چیک کریں', 'Paid so far': 'اب تک ادا', 'Reference no.': 'حوالہ نمبر',
  'Owner approval needed above (blank = never)': 'اس رقم سے اوپر مالک کی منظوری (خالی = کبھی نہیں)',
  'Channel name': 'چینل کا نام', 'Add member by email': 'ای میل سے رکن شامل کریں', 'Remove': 'ہٹائیں',
};

let lang: Lang = 'en';
const listeners = new Set<() => void>();
export const getLang = () => lang;
export function setLang(l: Lang) {
  lang = l;
  AsyncStorage.setItem('expensechat.lang', l).catch(() => {});
  const rtl = l === 'ur';
  if (Platform.OS === 'web') document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  else if (I18nManager.isRTL !== rtl) { I18nManager.allowRTL(rtl); I18nManager.forceRTL(rtl); } // native applies after app restart
  listeners.forEach(f => f());
}
AsyncStorage.getItem('expensechat.lang').then(l => { if (l === 'ur' || l === 'en') setLang(l); }).catch(() => {});

/** Translate; unknown keys fall back to English. Re-renders callers on language change. */
export function useT() {
  useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, getLang, getLang);
  return (s: string) => (lang === 'ur' ? ur[s] ?? s : s);
}

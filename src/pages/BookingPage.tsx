// ATEMA STUDIO — Luxury Booking Page
// Design: V4/V5 prototype — Cormorant Garamond · Amiri · Tajawal
// Photos: drop your images into /public/photos/ (engagement.jpg, classic.jpg, royal.jpg, signature.jpg, couture.jpg, hero.jpg)

import { Fragment, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { usePackagesData, getLocalizedFeatures } from '../hooks/usePackagesData';
import type { Package } from '../hooks/usePackagesData';
import { useAddonsData } from '../hooks/useAddonsData';
import type { Addon } from '../hooks/useAddonsData';
import { createBooking } from '../services/booking';
import type { CreateBookingRequest } from '../types';
import { generateContractHTML, saveContract } from '../services/contract';
import { generateInvoiceHTML, generateInvoiceNumber, saveInvoice } from '../services/invoice';
import MoyasarForm from '../components/MoyasarForm';
import PaymentMethodChooser from '../components/PaymentMethodChooser';
import BankTransferPayment from '../components/BankTransferPayment';
import DatePicker from '../components/DatePicker';
import DiscountInput from '../components/DiscountInput';
import { useAppSettings } from '../hooks/useAppSettings';
import { computeVat } from '../services/settings';
import { hoursAr } from '../../supabase/functions/_shared/hours';
import { grossForPackage, promoForPackage, effectivePromoPercent, promoMinPrice } from '../../supabase/functions/_shared/pricing';
import type { DiscountKind } from '../services/discount';
import { previewDiscountCode } from '../services/discount';
import { X, Loader2 } from 'lucide-react';
import { useTheme, getInitialTheme } from '../hooks/useTheme';
import { useLang } from '../hooks/useLang';
import { getBookingPalette } from '../theme/themes';
import type { ThemeName } from '../theme/themes';
import {
  normalizeSaudiMobile, validEmail, isFutureOrToday, clampText,
} from '../utils/validation';
import SiteHeader from '../components/SiteHeader';
import SiteFooter from '../components/SiteFooter';
import Testimonials from '../components/Testimonials';
import FAQ from '../components/FAQ';
import PackageComparison from '../components/PackageComparison';
import { LayoutGrid, Rows3 } from 'lucide-react';

// ── Design tokens — theme-aware, live-mutated on theme change ────────────────
// T is a module-level object that mirrors the active theme palette. The main
// BookingPage component calls syncT(theme) during render so all inner helpers
// (PkgCard, SummaryPanel, etc.) read the correct hex values without prop
// drilling. Re-render is triggered by useTheme() returning a new name.
const T = { ...getBookingPalette(getInitialTheme()) };
let activeTheme: ThemeName = getInitialTheme();
function syncT(name: ThemeName) {
  if (name === activeTheme) return;
  Object.assign(T, getBookingPalette(name));
  activeTheme = name;
}

type Lang = 'ar' | 'en';
const tx = (lang: Lang, ar: string, en: string) => lang === 'ar' ? ar : en;

// ── Visual config (gradient + photo) by package name keywords or price tier ───
// Tier 0–5 corresponds to the original ivory palette steps (lightest → darkest).
// Per-theme gradient stops below map each tier to a different visual mood.
const PKG_GRADIENTS: Record<ThemeName, string[]> = {
  ivory: [
    'linear-gradient(160deg,#F0E6DA,#E8D9C5)', // 0 engagement
    'linear-gradient(160deg,#EDE4D8,#D6BFA3)', // 1 customise
    'linear-gradient(160deg,#D6BFA3,#C4A882)', // 2 classic
    'linear-gradient(160deg,#C4A882,#8C6B4F)', // 3 royal
    'linear-gradient(160deg,#6B5440,#2C2C2C)', // 4 signature
    'linear-gradient(160deg,#1A1A1A,#2C2C2C)', // 5 couture
  ],
  noir: [
    'linear-gradient(160deg,#1F1A12,#2A2418)', // 0 engagement (warm dusk)
    'linear-gradient(160deg,#1C1C1C,#322B1E)', // 1 customise
    'linear-gradient(160deg,#2A2418,#3D3320)', // 2 classic
    'linear-gradient(160deg,#3D3320,#5C4520)', // 3 royal (gilded)
    'linear-gradient(160deg,#1A1610,#0F0D08)', // 4 signature (noir)
    'linear-gradient(160deg,#0B0B0B,#1A1610)', // 5 couture (deepest)
  ],
};
function gradFor(tier: number): string {
  const stops = PKG_GRADIENTS[activeTheme] ?? PKG_GRADIENTS.ivory;
  return stops[Math.max(0, Math.min(stops.length - 1, tier))];
}
// Package hero photo mapping. Updated 2026-05-21: replaced 4-quadrant
// collages with single-frame portraits where stronger ones exist, and
// added per-photo object-position so faces aren't cropped off when the
// card crops at center.
//
// • engagement — keep B6B52466 (Saudi engagement story: sky-blue + tulips
//   + groom in ghutra) for the on-brand cultural beat. object-position
//   pulls toward top-left so the bride's hands and tulips dominate.
// • customise  — IMG_5506: a smiling, approachable portrait. Customise
//   is the most personal tier; a real face speaks louder than styling.
// • classic    — IMG_5620: pearl-crown veil, downward gaze, bouquet —
//   the most "classical bride" of the set.
// • royal      — IMG_5607: pearl-crown side profile with foreground
//   roses — opulence-whispered romance.
// • signature  — IMG_5525: contemplative portrait, hand on chin —
//   "her own seal." Editorial restraint.
// • couture    — IMG_5623: joyful, full editorial polish, pearl crown.
//
// object_position is the CSS `object-position` value passed to <img>. It
// shifts what gets shown when the cover-crop trims the photo. For
// face-in-upper-third portraits, `center 25%` keeps the face visible.
interface PkgPhoto { file: string; position: string; }
const PKG_PHOTO: Record<string, PkgPhoto> = {
  // Engagement — same couture model as the adjacent cards (was a pastel
  // couple shot with a different model, which read as off-set). IMG_3715 is
  // held out of the portfolio pool so the card doesn't duplicate the gallery.
  engagement: { file: 'IMG_3715.JPG',                              position: 'center 22%' },
  // Custom Foundation — the singleton base for "Design Your Package".
  // Untitled-3.JPG — warm, welcoming smile from the same editorial set;
  // an inviting face for the entry tier where the bride starts building.
  // Distinct from every other package card so the base reads as its own thing.
  customBase: { file: 'Untitled-3.JPG',                            position: 'center 25%' },
  classic:    { file: 'IMG_5620.JPG',                              position: 'center 25%' },
  royal:      { file: 'IMG_5607.JPG',                              position: 'center 28%' },
  signature:  { file: 'IMG_5525.JPG',                              position: 'center 22%' },
  couture:    { file: 'IMG_5623.JPG',                              position: 'center 22%' },
};

function getVisual(pkg: Package): { gradient: string; photo: string; position: string } {
  const n = (pkg.name_ar + ' ' + pkg.name_en).toLowerCase();
  const pick = (tier: number, p: PkgPhoto) => ({ gradient: gradFor(tier), photo: p.file, position: p.position });

  // Short-circuit: the data flag wins over name-matching. Survives renames
  // and is_custom_base swaps without code changes.
  if (pkg.is_custom_base)                                                  return pick(1, PKG_PHOTO.customBase);

  if (n.includes('خطوبة') || n.includes('engagement'))                     return pick(0, PKG_PHOTO.engagement);
  if (n.includes('أساس')  || n.includes('foundation') || n.includes('مخصّص') || n.includes('مخصص') || n.includes('customis'))
                                                                            return pick(1, PKG_PHOTO.customBase);
  if (n.includes('كلاسيك') || n.includes('classic'))                       return pick(2, PKG_PHOTO.classic);
  if (n.includes('ملكي')   || n.includes('royal'))                         return pick(3, PKG_PHOTO.royal);
  if (n.includes('توقيع')  || n.includes('signature'))                     return pick(4, PKG_PHOTO.signature);
  if (n.includes('couture')|| n.includes('كوتور') || n.includes('كوتيور')) return pick(5, PKG_PHOTO.couture);
  // Price-tier fallback for ad-hoc custom packages without a name match.
  if (pkg.price < 2500)  return pick(0, PKG_PHOTO.engagement);
  if (pkg.price < 5500)  return pick(2, PKG_PHOTO.classic);
  if (pkg.price < 11000) return pick(3, PKG_PHOTO.royal);
  if (pkg.price < 14000) return pick(4, PKG_PHOTO.signature);
  return pick(5, PKG_PHOTO.couture);
}


const CITIES = [
  { value:'jubail',  ar:'الجبيل (مجاني)',              en:'Jubail (free)',           fee:0    },
  { value:'dammam',  ar:'الدمام — +٢٠٠ ر.س',          en:'Dammam — +200 SAR',       fee:200  },
  { value:'khobar',  ar:'الخبر — +٢٠٠ ر.س',           en:'Al Khobar — +200 SAR',    fee:200  },
  { value:'qatif',   ar:'القطيف — +٢٠٠ ر.س',          en:'Qatif — +200 SAR',        fee:200  },
  { value:'ahsa',    ar:'الأحساء / الهفوف — +٤٥٠ ر.س', en:'Al Ahsa — +450 SAR',     fee:450  },
  { value:'riyadh',  ar:'الرياض — يُحدد بالتواصل',     en:'Riyadh — contact us',     fee:0    },
  { value:'other',   ar:'أخرى — يُحدد بالتواصل',       en:'Other — contact us',      fee:0    },
];

// ── Helpers ───────────────────────────────────────────────────────────────────
const BASE = import.meta.env.BASE_URL; // '/' on the custom domain (atemastudio.xyz)

// ── «هدية من أتيما» — the standing gift on the upper tiers ────────────────────
// `Promo` is the offer resolved from app_settings (pct 0 = no offer). The
// riyal amount is promoForPackage — the same function the create-booking
// Edge Function calls, so the ribbon can never promise a different number
// from the one she is charged.
type Promo = { pct: number; min: number };
const NO_PROMO: Promo = { pct: 0, min: 0 };
const promoOff = (pkg: Package | undefined, promo: Promo) =>
  pkg ? promoForPackage({ price: pkg.price, percent: promo.pct, minPrice: promo.min }) : 0;
const fmtPct = (lang: Lang, pct: number) =>
  lang === 'ar' ? `${pct.toLocaleString('ar-SA')}٪` : `${pct}%`;

/** Diagonal corner sash. Sits on the corner opposite the package badge (the
 *  badge takes the reading-start corner), inside the photo's overflow:hidden.
 *  Gold sash with T.blush ink: dark ink on Noir's champagne gold, ivory ink
 *  on Atelier's bronze — readable in both themes without a literal. */
function PromoRibbon({ lang, pct }: { lang: Lang; pct: number }) {
  const ar = lang === 'ar';
  return (
    <div aria-label={tx(lang, `هدية من أتيما — خصم ${pct}٪`, `A gift from ATEMA — ${pct}% off`)}
      style={{
        position:'absolute', top:'40px', width:'210px', textAlign:'center',
        ...(ar ? { left:'-55px', transform:'rotate(-45deg)' }
               : { right:'-55px', transform:'rotate(45deg)' }),
        background:`linear-gradient(90deg, ${T.goldLt}, ${T.gold} 50%, ${T.goldLt})`,
        color: T.blush,
        padding:'5px 0', zIndex:2, pointerEvents:'none',
        fontFamily:'Tajawal, sans-serif', fontSize:'0.68rem', fontWeight:700,
        letterSpacing: ar ? 0 : '0.08em', lineHeight:1.25,
        boxShadow:'0 3px 10px rgba(0,0,0,0.3)',
      }}>
      {tx(lang, 'هدية من أتيما', 'ATEMA GIFT')} · {fmtPct(lang, pct)}
    </div>
  );
}

/** List price struck through above the gifted price. */
function GiftedPrice({ lang, pkg, off, size }: { lang: Lang; pkg: Package; off: number; size: string }) {
  return (
    <span style={{ display:'inline-flex', flexDirection:'column', lineHeight:1 }}>
      {off > 0 && (
        <span style={{ fontFamily:"'Cormorant Garamond', serif", fontSize:'0.95rem',
          color: T.taupe, textDecoration:'line-through', opacity:0.75, marginBottom:'4px' }}>
          {pkg.price.toLocaleString()}
        </span>
      )}
      <span style={{ display:'inline-flex', alignItems:'baseline', gap:'6px' }}>
        <span style={{ fontFamily:"'Cormorant Garamond', serif", fontSize: size,
          fontWeight:600, color: T.gold, lineHeight:1 }}>
          {(pkg.price - off).toLocaleString()}
        </span>
        <span style={{ fontSize:'0.75rem', color: T.taupe,
          fontFamily: lang==='ar' ? 'Tajawal, sans-serif' : 'Inter, sans-serif' }}>
          {lang==='ar' ? 'ر.س' : 'SAR'}
        </span>
      </span>
      {off > 0 && (
        <span style={{ fontFamily:'Tajawal, sans-serif', fontSize:'0.68rem', color: T.gold,
          marginTop:'5px', letterSpacing:0 }}>
          {tx(lang, `هدية من أتيما: ${off.toLocaleString('ar-SA')} ر.س`, `ATEMA gift: ${off.toLocaleString()} SAR off`)}
        </span>
      )}
    </span>
  );
}

// ── Package Card ──────────────────────────────────────────────────────────────
function PkgCard({ pkg, lang, selected, onSelect, onDetails, promo = NO_PROMO }: {
  pkg: Package; lang: Lang; selected: boolean; onSelect: () => void; onDetails: () => void;
  promo?: Promo;
}) {
  const off = promoOff(pkg, promo);
  const [photoOk, setPhotoOk] = useState(true);
  const visual = getVisual(pkg);
  const lightCard = pkg.price < 8500;
  const textOnPhoto = lightCard ? T.espresso : '#F5EDE2';

  return (
    <div className="pkg-card-wrap" onClick={onDetails} style={{
      borderRadius:'16px', overflow:'hidden', cursor:'pointer',
      background: T.pearl,
      border: `1.5px solid ${selected ? T.sand : 'rgba(201,179,147,0.18)'}`,
      boxShadow: selected ? `0 8px 32px rgba(168,139,95,0.2)` : '0 2px 14px rgba(61,46,31,0.05)',
    }}>
      {/* Photo / gradient area */}
      <div style={{ position:'relative', height:'200px', overflow:'hidden',
        background: visual.gradient }}>
        {photoOk && (
          // <picture> serves the lightweight WebP variant to modern browsers
          // and falls back to the optimised JPEG everywhere else.
          // lazy + async decoding keeps the booking-page first paint fast —
          // package photos sit below the hero so they don't need to block.
          <picture>
            <source type="image/webp"
              srcSet={`${BASE}photos/${visual.photo.replace(/\.[^.]+$/, '.webp')}`} />
            <img src={`${BASE}photos/${visual.photo}`} alt={pkg.name_ar}
              className="pkg-photo"
              loading="lazy"
              decoding="async"
              width={400} height={200}
              style={{ position:'absolute', inset:0, width:'100%', height:'100%',
                objectPosition: visual.position }}
              onError={() => setPhotoOk(false)} />
          </picture>
        )}
        {/* Overlay */}
        <div style={{ position:'absolute', inset:0,
          background:'linear-gradient(to bottom, transparent 40%, rgba(36,25,16,0.32) 100%)' }} />
        {off > 0 && <PromoRibbon lang={lang} pct={promo.pct} />}
        {/* Badge — dark brown gradient pill with bright ivory ink, readable on
            both themes (T.champagne resolves dark in noir, so we lock the
            badge text to a literal ivory). */}
        {pkg.badge && (
          <div style={{ position:'absolute', top:'12px',
            ...(lang === 'ar' ? { right:'12px' } : { left:'12px' }),
            background:'linear-gradient(135deg,#3D2E1F,#5C4520)',
            color:'#EFE3D1',
            border:'1px solid rgba(212,175,122,0.55)',
            borderRadius:'20px', padding:'4px 14px',
            fontSize:'0.7rem', fontWeight:600, fontFamily:'Tajawal, sans-serif',
            letterSpacing:'0.06em',
            boxShadow:'0 2px 8px rgba(0,0,0,0.35)' }}>
            {pkg.badge}
          </div>
        )}
        {/* Hours pill */}
        {pkg.duration_hours > 0 && (
          <div style={{ position:'absolute', bottom:'12px',
            ...(lang === 'ar' ? { left:'12px' } : { right:'12px' }),
            background:'rgba(255,255,255,0.18)', backdropFilter:'blur(8px)',
            color: textOnPhoto, borderRadius:'12px', padding:'3px 10px',
            fontSize:'0.7rem', fontFamily: lang==='ar'?'Tajawal':'Inter',
            border:'1px solid rgba(255,255,255,0.25)' }}>
            {lang==='ar' ? hoursAr(pkg.duration_hours) : `${pkg.duration_hours}h`}
          </div>
        )}
      </div>

      {/* Card body */}
      <div style={{ padding:'18px 18px 16px' }}>
        {/* Name */}
        <div style={{ marginBottom:'4px' }}>
          <div style={{ fontFamily:"'Amiri', serif", fontSize:'1rem',
            color: T.coffee, lineHeight:1.4 }}>
            {pkg.name_ar}
          </div>
          <div style={{ fontFamily:"'Cormorant Garamond', serif", fontWeight:300,
            fontSize:'0.78rem', letterSpacing:'0.06em', color: T.taupe }}>
            {pkg.name_en}
          </div>
        </div>

        {/* Price */}
        <div style={{ display:'flex', alignItems:'baseline', gap:'6px', margin:'12px 0' }}>
          <GiftedPrice lang={lang} pkg={pkg} off={off} size="1.85rem" />
        </div>

        {/* Features — bilingual via getLocalizedFeatures (features_en
            populated by audit migration; falls back to Arabic when null). */}
        <ul style={{ listStyle:'none', padding:0, margin:'0 0 16px', display:'flex', flexDirection:'column', gap:'5px' }}>
          {getLocalizedFeatures(pkg, lang).map((f, i) => (
            <li key={i} style={{ display:'flex', alignItems:'flex-start', gap:'8px',
              fontSize:'0.8rem', color: T.mocha, lineHeight:1.5 }}>
              <span style={{ width:'4px', height:'4px', borderRadius:'50%',
                background: T.sand, marginTop:'7px', flexShrink:0 }} />
              {f}
            </li>
          ))}
        </ul>

        {/* CTA */}
        <button onClick={e => { e.stopPropagation(); onSelect(); }} style={{
          width:'100%', padding:'10px', borderRadius:'8px', cursor:'pointer',
          fontFamily: lang==='ar'?'Tajawal':'Inter', fontSize:'0.85rem', fontWeight:500,
          transition:'all 0.25s', border:`1.5px solid ${T.sand}`,
          background: selected ? T.espresso : 'transparent',
          color: selected ? T.champagne : T.gold,
        }}>
          {selected ? tx(lang,'✓ تم الاختيار','✓ Selected') : tx(lang,'اختاري هذه الباقة','Choose Package')}
        </button>
      </div>
    </div>
  );
}

// ── Package Details Modal ─────────────────────────────────────────────────────
function PkgDetailsModal({ pkg, lang, selected, onSelect, onClose, promo = NO_PROMO }: {
  pkg: Package; lang: Lang; selected: boolean; onSelect: () => void; onClose: () => void;
  promo?: Promo;
}) {
  const off = promoOff(pkg, promo);
  const [photoOk, setPhotoOk] = useState(true);
  const visual = getVisual(pkg);

  return (
    <div onClick={onClose} style={{
      position:'fixed', inset:0, zIndex:1100,
      background:'rgba(26,26,26,0.55)', backdropFilter:'blur(4px)',
      display:'flex', alignItems:'center', justifyContent:'center', padding:'20px',
    }}>
      <div onClick={e => e.stopPropagation()} dir="rtl" style={{
        background: T.popupBg, borderRadius:'20px', width:'100%', maxWidth:'480px',
        maxHeight:'90vh', overflowY:'auto',
        border: `1px solid ${T.popupBorder}`,
        boxShadow:'0 24px 64px rgba(26,26,26,0.22)',
      }}>
        {/* Photo header */}
        <div style={{ position:'relative', height:'220px', borderRadius:'20px 20px 0 0',
          overflow:'hidden', background: visual.gradient, flexShrink:0 }}>
          {photoOk && (
            <picture>
              <source type="image/webp"
                srcSet={`${BASE}photos/${visual.photo.replace(/\.[^.]+$/, '.webp')}`} />
              <img src={`${BASE}photos/${visual.photo}`} alt={pkg.name_ar}
                decoding="async"
                style={{ position:'absolute', inset:0, width:'100%', height:'100%',
                  objectFit:'cover', objectPosition: visual.position }}
                onError={() => setPhotoOk(false)} />
            </picture>
          )}
          <div style={{ position:'absolute', inset:0,
            background:'linear-gradient(to bottom, transparent 30%, rgba(26,16,8,0.52) 100%)' }} />
          {/* Close */}
          <button onClick={onClose} style={{
            position:'absolute', top:'12px', left:'12px',
            background:'rgba(255,255,255,0.18)', backdropFilter:'blur(6px)',
            border:'1px solid rgba(255,255,255,0.3)', borderRadius:'50%',
            width:'34px', height:'34px', cursor:'pointer', color:'white',
            display:'flex', alignItems:'center', justifyContent:'center', fontSize:'1.1rem',
          }}>×</button>
          {pkg.badge && (
            <div style={{ position:'absolute', top:'12px', right:'12px',
              background:'linear-gradient(135deg,#3D2E1F,#5C4520)',
              color:'#EFE3D1',
              border:'1px solid rgba(212,175,122,0.55)',
              borderRadius:'20px', padding:'4px 14px',
              fontSize:'0.7rem', fontWeight:600, fontFamily:'Tajawal, sans-serif',
              letterSpacing:'0.06em',
              boxShadow:'0 2px 8px rgba(0,0,0,0.35)' }}>
              {pkg.badge}
            </div>
          )}
          <div style={{ position:'absolute', bottom:'16px', right:'18px' }}>
            <div style={{ fontFamily:"'Amiri',serif", fontSize:'1.4rem', color:'white', lineHeight:1.2 }}>
              {pkg.name_ar}
            </div>
            <div style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'0.85rem',
              color:'rgba(255,255,255,0.75)', letterSpacing:'0.06em' }}>
              {pkg.name_en}
            </div>
          </div>
        </div>

        {off > 0 && (
          <div style={{ background:`linear-gradient(90deg, ${T.goldLt}, ${T.gold} 50%, ${T.goldLt})`,
            color: T.blush, textAlign:'center', padding:'7px 12px',
            fontFamily:'Tajawal, sans-serif', fontSize:'0.8rem', fontWeight:700 }}>
            {tx(lang, `هدية من أتيما — خصم ${fmtPct('ar', promo.pct)} على هذه الباقة`,
                      `A gift from ATEMA — ${promo.pct}% off this package`)}
          </div>
        )}

        {/* Body */}
        <div style={{ padding:'24px 24px 28px' }}>
          {/* Price + hours */}
          <div style={{ display:'flex', alignItems:'baseline', justifyContent:'space-between',
            marginBottom:'20px' }}>
            <div style={{ display:'flex', alignItems:'baseline', gap:'6px' }}>
              <GiftedPrice lang={lang} pkg={pkg} off={off} size="2.2rem" />
            </div>
            {pkg.duration_hours > 0 && (
              <div style={{ background: T.cream, borderRadius:'10px', padding:'4px 12px',
                fontSize:'0.78rem', color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                {lang==='ar' ? `${hoursAr(pkg.duration_hours)} من التصوير` : `${pkg.duration_hours}h session`}
              </div>
            )}
          </div>

          {/* Features — bilingual via getLocalizedFeatures (see PkgCard above). */}
          {getLocalizedFeatures(pkg, lang).length > 0 && (
            <>
              <div style={{ fontSize:'0.7rem', letterSpacing:'0.18em', color: T.taupe,
                fontFamily:"'Cormorant Garamond',serif", textTransform:'uppercase',
                marginBottom:'12px' }}>
                {lang==='ar' ? 'تشمل الباقة' : 'WHAT\'S INCLUDED'}
              </div>
              <ul style={{ listStyle:'none', padding:0, margin:'0 0 24px',
                display:'flex', flexDirection:'column', gap:'8px' }}>
                {getLocalizedFeatures(pkg, lang).map((f, i) => (
                  <li key={i} style={{ display:'flex', alignItems:'flex-start', gap:'10px',
                    fontSize:'0.88rem', color: T.mocha, lineHeight:1.6 }}>
                    <span style={{ width:'5px', height:'5px', borderRadius:'50%', flexShrink:0,
                      background: T.gold, marginTop:'8px' }} />
                    {f}
                  </li>
                ))}
              </ul>
            </>
          )}

          {/* Select button */}
          <button onClick={() => { onSelect(); onClose(); }} style={{
            width:'100%', padding:'13px', borderRadius:'10px', cursor:'pointer',
            fontFamily:'Tajawal,sans-serif', fontSize:'0.95rem', fontWeight:600,
            border:'none', transition:'all 0.25s',
            background: selected ? T.gold : T.espresso,
            color: T.champagne,
          }}>
            {selected ? tx(lang,'✓ تم اختيار هذه الباقة','✓ Package Selected') : tx(lang,'اختاري هذه الباقة','Choose This Package')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Helper: detect hour-quantity addons ───────────────────────────────────────
const isHourAddon = (addon: { name_ar: string; name_en: string }) => {
  const s = (addon.name_ar + ' ' + addon.name_en).toLowerCase();
  return s.includes('ساعة') || s.includes('ساعه') || s.includes('hour');
};

// ── Addon Row ─────────────────────────────────────────────────────────────────
function AddonRow({ addon, lang, active, qty, onToggle, onQtyChange }: {
  addon: Addon; lang: Lang; active: boolean; qty: number;
  onToggle: () => void; onQtyChange: (q: number) => void;
}) {
  const isHour   = isHourAddon(addon);
  const isActive = isHour ? qty > 0 : active;
  const setQty   = (v: number) => onQtyChange(Math.max(0, Math.min(12, v)));

  return (
    <div onClick={() => { if (!isHour) onToggle(); }} style={{
      display:'flex', alignItems:'center', gap:'14px', padding:'14px 18px',
      borderRadius:'12px', cursor: isHour ? 'default' : 'pointer', transition:'all 0.22s',
      background: isActive ? 'rgba(212,175,122,0.16)' : 'var(--a-surface-alt)',
      border:`1px solid ${isActive ? 'var(--a-border-strong)' : 'var(--a-border)'}`,
    }}>
      {isHour ? (
        <div style={{ display:'flex', alignItems:'center', gap:'4px', flexShrink:0 }}>
          <button onClick={e => { e.stopPropagation(); setQty(qty + 1); }} style={{
            width:'28px', height:'28px', borderRadius:'50%', border:`1px solid ${T.sand}`,
            background: T.gold, color:'#0B0B0B', cursor:'pointer', fontSize:'1.1rem',
            display:'flex', alignItems:'center', justifyContent:'center',
          }}>+</button>
          <input type="number" min="0" max="12" value={qty}
            onClick={e => e.stopPropagation()}
            onChange={e => setQty(parseInt(e.target.value) || 0)}
            style={{ width:'36px', textAlign:'center', border:`1px solid ${T.dune}`,
              borderRadius:'6px', padding:'4px 2px', fontSize:'0.85rem',
              fontFamily:"'Cormorant Garamond',serif", color: T.coffee,
              background:'var(--a-surface)', outline:'none' }} />
          <button onClick={e => { e.stopPropagation(); setQty(qty - 1); }} style={{
            width:'28px', height:'28px', borderRadius:'50%', border:`1px solid ${T.sand}`,
            background: qty > 0 ? T.gold : 'transparent',
            color: qty > 0 ? '#0B0B0B' : T.taupe, cursor:'pointer', fontSize:'1.1rem',
            display:'flex', alignItems:'center', justifyContent:'center',
          }}>−</button>
        </div>
      ) : (
        <button className={`atema-toggle ${active ? 'on' : ''}`}
          onClick={e => { e.stopPropagation(); onToggle(); }} />
      )}

      <div style={{ flex:1 }}>
        <div style={{ fontSize:'0.88rem', fontWeight:500, color: T.coffee,
          fontFamily: lang==='ar'?'Tajawal':'Inter' }}>
          {lang==='ar' ? addon.name_ar : addon.name_en}
        </div>
        {isHour && (
          <div style={{ fontSize:'0.72rem', color: T.taupe,
            fontFamily: lang==='ar'?'Tajawal':'Inter', marginTop:'2px' }}>
            {addon.price.toLocaleString()} {lang==='ar'?'ر.س':'SAR'} / {tx(lang,'ساعة','hr')}
          </div>
        )}
      </div>

      <div style={{ fontFamily:"'Cormorant Garamond', serif", fontSize:'1rem',
        color: isActive ? T.gold : T.taupe, fontWeight:400, whiteSpace:'nowrap' }}>
        {isHour
          ? (qty > 0 ? (addon.price * qty).toLocaleString() : '—')
          : addon.price.toLocaleString()}
        {' '}<span style={{ fontSize:'0.7rem', color:T.taupe, fontFamily: lang==='ar'?'Tajawal':'Inter' }}>
          {isHour ? (qty > 0 ? (lang==='ar'?'ر.س':'SAR') : '') : (lang==='ar'?'ر.س':'SAR')}
        </span>
      </div>
    </div>
  );
}


// ── Summary Panel ─────────────────────────────────────────────────────────────
type AddonLine = { id: string; nameAr: string; nameEn: string; price: number };

export interface AppliedDiscountState {
  code: string;
  amount: number;
  kind: DiscountKind;
  value: number;
  /** Patch H-7b: optional cap for percent codes. */
  maxDiscount?: number | null;
  /** Patch H-7b: true when applied amount equals the cap. */
  capped?: boolean;
}

/** Mobile twin of the SummaryPanel discount rows — the sidebar is desktop-only,
 *  so without this a phone visitor had no way to enter a code at all. */
function MobileDiscount({ lang, grossSubtotal, subtotal, applied, onApply, onClear }: {
  lang: Lang; grossSubtotal: number; subtotal: number;
  applied: AppliedDiscountState | null;
  onApply: (d: AppliedDiscountState) => void; onClear: () => void;
}) {
  return (
    <div style={{ textAlign: 'start', marginBottom: '16px' }}>
      <DiscountInput
        lang={lang}
        subtotal={grossSubtotal}
        applied={applied}
        onApplied={onApply}
        onCleared={onClear}
        ink={T.coffee}
        gold={T.gold}
        muted={T.taupe}
        fieldBg="rgba(255,255,255,0.55)"
      />
      {applied && (
        <div style={{ display:'flex', justifyContent:'space-between', fontSize:'0.8rem' }}>
          <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
            {tx(lang,'بعد الخصم','After discount')}
          </span>
          <span style={{ color: T.mocha, fontWeight: 600 }}>
            <span style={{ textDecoration:'line-through', opacity:0.55, marginInlineEnd:'8px' }}>
              {grossSubtotal.toLocaleString()}
            </span>
            {subtotal.toLocaleString()}
          </span>
        </div>
      )}
    </div>
  );
}

function SummaryPanel({
  lang, pkg, addonLines, subtotal, vat, total, vatEnabled, onBook,
  grossSubtotal, applied, onApplyDiscount, onClearDiscount, noPrint = false, promo = NO_PROMO,
}: {
  /** The standing gift — shown as its own line under the package price. */
  promo?: Promo;
  lang: Lang; pkg: Package | undefined; addonLines: AddonLine[];
  /** Show the «بدون طباعة» deduction as its own line. Without it the panel
   *  lists the full package price and then a smaller subtotal, which reads
   *  like an arithmetic error. */
  noPrint?: boolean;
  subtotal: number; vat: number; total: number; vatEnabled: boolean;
  onBook: () => void;
  /** Pre-discount subtotal — what the bride types a code against. */
  grossSubtotal: number;
  applied: AppliedDiscountState | null;
  onApplyDiscount: (d: AppliedDiscountState) => void;
  onClearDiscount: () => void;
}) {
  return (
    <div className="glass" style={{ borderRadius:'16px', padding:'22px 20px' }}>
      <h3 style={{ fontFamily:"'Amiri', serif", fontSize:'1rem', color: T.coffee,
        marginBottom:'18px' }}>
        {tx(lang,'ملخص الطلب','Order Summary')}
      </h3>

      {pkg ? (
        <>
          <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'10px' }}>
            <span style={{ fontSize:'0.85rem', color: T.mocha, fontFamily:'Tajawal,sans-serif' }}>
              {lang==='ar' ? pkg.name_ar : pkg.name_en}
            </span>
            <span style={{ fontFamily:"'Cormorant Garamond',serif", color: T.gold, fontSize:'0.95rem' }}>
              {pkg.price.toLocaleString()}
            </span>
          </div>

          {promoOff(pkg, promo) > 0 && (
            <div style={{ display:'flex', justifyContent:'space-between',
              marginBottom:'10px', fontSize:'0.8rem' }}>
              <span style={{ color: T.gold, fontFamily:'Tajawal,sans-serif' }}>
                − {tx(lang, `هدية من أتيما (${fmtPct('ar', promo.pct)})`, `ATEMA gift (${promo.pct}%)`)}
              </span>
              <span style={{ color: T.gold, fontFamily:"'Cormorant Garamond',serif" }}>
                −{promoOff(pkg, promo).toLocaleString()}
              </span>
            </div>
          )}

          {noPrint && (pkg.no_print_discount ?? 0) > 0 && (
            <div style={{ display:'flex', justifyContent:'space-between',
              marginBottom:'10px', fontSize:'0.8rem' }}>
              <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                − {tx(lang,'بدون طباعة','Without printing')}
              </span>
              <span style={{ color: T.taupe, fontFamily:"'Cormorant Garamond',serif" }}>
                −{(pkg.no_print_discount ?? 0).toLocaleString()}
              </span>
            </div>
          )}

          {addonLines.map(a => (
            <div key={a.id} style={{ display:'flex', justifyContent:'space-between',
              marginBottom:'7px', fontSize:'0.8rem' }}>
              <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                + {lang==='ar' ? a.nameAr : a.nameEn}
              </span>
              <span style={{ color: T.taupe, fontFamily:"'Cormorant Garamond',serif" }}>
                {a.price.toLocaleString()}
              </span>
            </div>
          ))}

          <div style={{ height:'1px', background:'rgba(201,179,147,0.25)', margin:'14px 0' }} />

          {/* Gross subtotal (always shown when a discount is applied so the
              bride sees the math; when no discount + VAT off, hidden as before). */}
          {(applied || vatEnabled) && (
            <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'6px',
              fontSize:'0.8rem' }}>
              <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                {tx(lang,'المجموع الفرعي','Subtotal')}
              </span>
              <span style={{ color: T.mocha,
                textDecoration: applied ? 'line-through' : 'none',
                textDecorationColor: applied ? 'rgba(140,107,79,0.45)' : undefined,
              }}>
                {grossSubtotal.toLocaleString()}
              </span>
            </div>
          )}

          {/* Discount input — sits between subtotal and VAT */}
          <DiscountInput
            lang={lang}
            subtotal={grossSubtotal}
            applied={applied}
            onApplied={onApplyDiscount}
            onCleared={onClearDiscount}
            ink={T.coffee}
            gold={T.gold}
            muted={T.taupe}
            fieldBg="rgba(255,255,255,0.55)"
          />

          {applied && (
            <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'6px',
              fontSize:'0.8rem' }}>
              <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                {tx(lang,'بعد الخصم','After discount')}
              </span>
              <span style={{ color: T.mocha, fontWeight: 600 }}>
                {subtotal.toLocaleString()}
              </span>
            </div>
          )}

          {vatEnabled && (
            <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'12px',
              fontSize:'0.8rem' }}>
              <span style={{ color: T.taupe, fontFamily:'Tajawal,sans-serif' }}>
                {tx(lang,'VAT ١٥٪','VAT 15%')}
              </span>
              <span style={{ color: T.taupe }}>{vat.toLocaleString()}</span>
            </div>
          )}

          <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'18px' }}>
            <span style={{ fontSize:'0.9rem', fontWeight:600, color: T.coffee,
              fontFamily:'Tajawal,sans-serif' }}>
              {tx(lang,'الإجمالي','Total')}
            </span>
            <span style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'1.4rem',
              color: T.gold, fontWeight:400 }}>
              {total.toLocaleString()} <span style={{ fontSize:'0.7rem', color:T.taupe,
                fontFamily:'Tajawal' }}>{lang==='ar'?'ر.س':'SAR'}</span>
            </span>
          </div>

          <button className="btn-primary" onClick={onBook}>
            {tx(lang,'إتمام الحجز ←','Book Now →')}
          </button>
          <p style={{ textAlign:'center', fontSize:'0.72rem', color: T.taupe,
            marginTop:'10px', fontFamily:'Tajawal,sans-serif', lineHeight:1.6 }}>
            {tx(lang,'الدفعة الأولى ٥٠٪ تُؤكد الحجز','50% deposit confirms your booking')}
          </p>
        </>
      ) : (
        <p style={{ color: T.taupe, fontSize:'0.85rem', fontFamily:'Tajawal,sans-serif',
          textAlign:'center', padding:'20px 0' }}>
          {tx(lang,'اختاري باقة للبدء','Choose a package to begin')}
        </p>
      )}
    </div>
  );
}

// ── T&C / Privacy Popup ───────────────────────────────────────────────────────
// Copy moved to src/content/legal.ts so /policy and this in-flow popup share
// the same source. The popup still renders Arabic only (the booking flow is
// Arabic-first) — the English copy is rendered on /policy.
import { TC_CONTENT_AR as TC_CONTENT, PDPL_CONTENT_AR as PDPL_CONTENT } from '../content/legal';

function LegalPopup({ title, htmlContent, onClose }: {
  title: string; htmlContent: string; onClose: () => void;
}) {
  return (
    <div onClick={onClose} style={{
      position:'fixed', inset:0, zIndex:1200,
      background:'rgba(26,26,26,0.6)', backdropFilter:'blur(4px)',
      display:'flex', alignItems:'center', justifyContent:'center', padding:'20px',
    }}>
      <div onClick={e => e.stopPropagation()} dir="rtl" style={{
        background:'white', borderRadius:'16px', width:'100%', maxWidth:'520px',
        maxHeight:'80vh', display:'flex', flexDirection:'column',
        boxShadow:'0 24px 64px rgba(26,26,26,0.25)',
      }}>
        {/* Header */}
        <div style={{ padding:'18px 22px 16px', borderBottom:'1px solid #E8D9C5',
          display:'flex', justifyContent:'space-between', alignItems:'center', flexShrink:0 }}>
          <div style={{ fontFamily:"'Amiri',serif", fontSize:'1.1rem', color:'#1A1A1A' }}>{title}</div>
          <button onClick={onClose} style={{ background:'none', border:'none', cursor:'pointer',
            color:'#8C6B4F', padding:'4px', lineHeight:1 }}>
            <X size={18} />
          </button>
        </div>
        {/* Scrollable body */}
        {/* SAFE (Patch M-1): htmlContent is only ever one of the hardcoded
            legal constants from src/content/legal.ts — never pass user data. */}
        <div style={{ overflowY:'auto', padding:'20px 22px 24px', flexGrow:1 }}
          dangerouslySetInnerHTML={{ __html: htmlContent }} />
        {/* Footer */}
        <div style={{ padding:'12px 22px', borderTop:'1px solid #E8D9C5', flexShrink:0, textAlign:'center' }}>
          <button onClick={onClose} style={{
            background:'#1A1A1A', color:'#E8D9C5', border:'none', borderRadius:'8px',
            padding:'9px 28px', cursor:'pointer', fontFamily:'Tajawal,sans-serif',
            fontSize:'0.85rem', fontWeight:600,
          }}>
            فهمتُ وأوافق
          </button>
        </div>
      </div>
    </div>
  );
}

// Above this booking value (SAR, pre-VAT, pre-discount) an email address stops
// being optional. The high tiers carry a contract, a tax invoice, a manage link
// and — for split plans — payment reminders, and all of those ride email; a
// booking of this size with no address on file leaves the studio with nothing
// but WhatsApp to reach the bride. Measured on package + add-ons (NOT the city
// travel fee, which says nothing about the booking's value), so a plain Classic
// at 5,500 crosses it while Engagement at 2,700 does not, and a custom package
// built past the line with add-ons is covered too.
const EMAIL_REQUIRED_ABOVE_SAR = 5000;

// ── Booking Form Modal ────────────────────────────────────────────────────────
function BookingFormModal({
  lang, pkg, total, activeAddons, addonLines, addTotal, vatEnabled, settings,
  appliedDiscount, noPrint, onClose, promo = NO_PROMO,
}: {
  lang: Lang; pkg: Package | undefined; total: number;
  promo?: Promo;
  /** She declined the printed album — carried into the payload, the contract
   *  and the invoice. Only ever true for a tier that offers the choice; the
   *  Edge Function re-checks it against the package row regardless. */
  noPrint: boolean;
  activeAddons: Set<string>;
  addonLines: AddonLine[];
  addTotal: number;
  vatEnabled: boolean;
  settings: import('../services/settings').AppSettings;
  appliedDiscount: AppliedDiscountState | null;
  onClose: () => void;
}) {
  const [form,      setForm]      = useState({
    name:'', phone:'', email:'', date:'', time:'', city:'', venue:'', notes:'',
    // Shoot-logistics (audit append, 2026-05). Empty string = "not set" so
    // the existing { name, phone… } pattern stays uniform; payload converts.
    eventType: '', guestCount: '', shotList: '',
  });
  const [agreed,    setAgreed]    = useState(false);
  const [pdpl,      setPdpl]      = useState(false);
  // Separate, revocable WhatsApp opt-in. PDPL-compliant — must NOT be
  // bundled with general consent. Defaults to false (opt-in by choice).
  const [waOptIn,   setWaOptIn]   = useState(false);
  const [popup,     setPopup]     = useState<'terms'|'privacy'|null>(null);
  const [state,     setState]     = useState<'idle'|'loading'|'choose'|'card'|'transfer'|'error'>('idle');
  const [errMsg,    setErrMsg]    = useState('');
  const [booked,    setBooked]    = useState<{ id: string; ref: string; deposit: number; total: number } | null>(null);
  const [contractHTML, setContractHTML] = useState<string>('');
  const [invoiceHTML,  setInvoiceHTML]  = useState<string>('');
  // Patch H-1: in-flight guard so rapid double-click can't fire two
  // createBooking() requests before the first one updates `state`.
  const submittingRef = useRef(false);

  // Email is optional on the small tiers, required above the threshold —
  // see EMAIL_REQUIRED_ABOVE_SAR. Derived here so the label, the hint and
  // the submit check all read the same rule.
  const bookingValue  = (pkg?.price ?? 0) + addTotal;
  const emailRequired = bookingValue > EMAIL_REQUIRED_ABOVE_SAR;

  // Whether Moyasar SDK key is present
  const moyasarKey = (import.meta.env.VITE_MOYASAR_PUBLISHABLE_KEY as string | undefined) ?? '';
  const keyPresent  = !!moyasarKey && !moyasarKey.includes('your_key_here');

  // Online payment is enabled when the key is present AND at least one method is turned on in settings
  const onlineMethodKeys: Array<'creditcard' | 'stcpay' | 'applepay' | 'mada'> = [];
  if (settings.payment_card_enabled)     onlineMethodKeys.push('creditcard', 'stcpay');
  if (settings.payment_mada_enabled)     onlineMethodKeys.push('mada');
  if (settings.payment_applepay_enabled) onlineMethodKeys.push('applepay');
  const moyasarEnabled = keyPresent && onlineMethodKeys.length > 0;

  // Build the subtitle label for the online payment button
  const onlineSubtitleParts = { ar: [] as string[], en: [] as string[] };
  if (settings.payment_card_enabled) {
    onlineSubtitleParts.ar.push('فيزا · ماستركارد · STC Pay');
    onlineSubtitleParts.en.push('Visa · Mastercard · STC Pay');
  }
  if (settings.payment_mada_enabled)     { onlineSubtitleParts.ar.push('مدى');       onlineSubtitleParts.en.push('Mada'); }
  if (settings.payment_applepay_enabled) { onlineSubtitleParts.ar.push('Apple Pay'); onlineSubtitleParts.en.push('Apple Pay'); }
  const onlineSubtitle = {
    ar: onlineSubtitleParts.ar.join(' · '),
    en: onlineSubtitleParts.en.join(' · '),
  };

  // The validation banner is a snapshot of one submit attempt, so it must
  // die the moment the bride starts correcting the field it accused — she
  // fills her name, the old «الرجاء إدخال الاسم» stays on screen, and the
  // form looks broken while it is in fact complete.
  const set = (k: string, v: string) => {
    setErrMsg('');
    setForm(p => ({ ...p, [k]: v }));
  };

  const isPaymentStage = state === 'choose' || state === 'card' || state === 'transfer';

  // Point the bride at the field the banner is talking about — on a phone
  // the form is long enough that «الرجاء إدخال الاسم» can fire while the
  // name input is three screens away.
  const failField = (id: string, msg: string) => {
    setErrMsg(msg);
    const el = document.getElementById(id);
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); (el as HTMLElement).focus({ preventScroll: true }); }
  };

  async function handleSubmit() {
    // ── In-flight guard (Patch H-1) ────────────────────────────────────
    if (submittingRef.current) return;

    // ── Consent gates (M-7: separate messages for clarity) ──────────────
    if (!agreed)            { setErrMsg(tx(lang,'يجب الموافقة على الشروط والأحكام','Please agree to the Terms & Conditions')); return; }
    if (!pdpl)              { setErrMsg(tx(lang,'يجب الموافقة على سياسة الخصوصية','Please accept the Privacy & PDPL policy')); return; }

    // ── Field presence ─────────────────────────────────────────────────
    const name = clampText(form.name, 120);
    if (!name)              { failField('bf-name', tx(lang,'الرجاء إدخال الاسم','Please enter your name')); return; }
    if (!form.phone.trim()) { failField('bf-phone', tx(lang,'الرجاء إدخال رقم الجوال','Please enter your phone')); return; }
    if (!form.date)         { setErrMsg(tx(lang,'الرجاء تحديد تاريخ المناسبة','Please select event date')); return; }
    if (!form.city)         { setErrMsg(tx(lang,'الرجاء اختيار المدينة','Please select city')); return; }
    // Audit append (2026-05): event_type is required so the studio can
    // prep correct staffing without a follow-up call.
    if (!form.eventType)    { setErrMsg(tx(lang,'الرجاء اختيار نوع المناسبة','Please select event type')); return; }

    // ── Field format (Patch C-2) ───────────────────────────────────────
    const normPhone = normalizeSaudiMobile(form.phone);
    if (!normPhone) {
      setErrMsg(tx(lang,
        'رقم الجوال غير صحيح — استخدمي صيغة سعودية (+9665XXXXXXXX أو 05XXXXXXXX)',
        'Invalid mobile — use Saudi format (+9665XXXXXXXX or 05XXXXXXXX)'));
      return;
    }
    // Above EMAIL_REQUIRED_ABOVE_SAR the address is mandatory: the contract,
    // the tax invoice and the manage link are all delivered by email.
    if (emailRequired && !form.email.trim()) {
      setErrMsg(tx(lang,
        'البريد الإلكتروني مطلوب لهذه الباقة — يصلكِ عليه العقد والفاتورة ورابط إدارة الحجز',
        'Email is required for this package — your contract, invoice and booking-management link are sent to it'));
      return;
    }
    if (form.email && !validEmail(form.email)) {
      setErrMsg(tx(lang,'البريد الإلكتروني غير صحيح','Invalid email address'));
      return;
    }
    if (!isFutureOrToday(form.date)) {
      setErrMsg(tx(lang,'لا يمكن حجز تاريخ ماضٍ','Cannot book a past date'));
      return;
    }

    // Edge Function requires a numeric package_id (FK into packages.id).
    // BookingFormModal is always invoked with pkg = activePkg, which is the
    // selected package on the Ready tab and basePkg (lowest-priced) on the
    // Design Your Package tab — so pkg should be defined whenever the
    // catalogue has loaded. Guard anyway so a flicker doesn't ship 'customise'.
    if (!pkg || typeof pkg.id !== 'number') {
      setErrMsg(tx(lang,'تعذّر تحميل الباقات — حاولي تحديث الصفحة','Packages could not be loaded — please refresh the page'));
      return;
    }

    setErrMsg(''); setState('loading');
    submittingRef.current = true;

    const cityFee  = CITIES.find(c => c.value === form.city)?.fee ?? 0;
    const promoAmt = promoOff(pkg, promo);
    const grossSub = grossForPackage({
      price: pkg?.price ?? 0,
      noPrint,
      noPrintEnabled: pkg?.no_print_enabled,
      noPrintDiscount: pkg?.no_print_discount,
      promoPercent: promo.pct, promoMinPrice: promo.min,
    }) + addTotal + cityFee;
    const promoDoc = promoAmt > 0 && pkg ? { percent: promo.pct, amount: promoAmt, listPrice: pkg.price } : null;
    const discAmt  = appliedDiscount
      ? Math.min(appliedDiscount.amount, grossSub)
      : 0;
    const subtotal = Math.max(0, grossSub - discAmt);
    const vat      = computeVat(subtotal, vatEnabled);
    const fullTotal = subtotal + vat;
    const deposit   = Math.round(fullTotal * 0.5); // 50% deposit

    // All customer text fields trimmed + capped before storage
    const cleanEmail  = clampText(form.email, 254);
    const cleanVenue  = clampText(form.venue, 200);
    const cleanNotes  = clampText(form.notes, 2000);

    // Audit append: parse + clean shoot-logistics fields
    const guestCountNum = form.guestCount.trim() === ''
      ? null
      : Number.parseInt(form.guestCount, 10);
    const guestCountClean: number | null = (
      guestCountNum !== null && Number.isFinite(guestCountNum) &&
      guestCountNum >= 0 && guestCountNum <= 5000
    ) ? guestCountNum : null;
    const cleanShotList = clampText(form.shotList, 2000);
    const eventTypeClean = form.eventType.trim() || undefined;

    try {
      const response = await createBooking({
        customerName:    name,
        customerPhone:   normPhone,
        customerEmail:   cleanEmail,
        packageId:       pkg.id,
        addOnIds:        Array.from(activeAddons),
        eventDate:       form.date,
        eventTime:       form.time || '18:00',
        city:            form.city,
        location:        cleanVenue || form.city,
        specialRequests: cleanNotes,
        subtotal, vat, total: fullTotal,
        discountCode:    appliedDiscount?.code ?? null,
        noPrint,
        // ── Audit append (2026-05) ───────────────────────────────────
        eventType:       eventTypeClean as CreateBookingRequest['eventType'],
        guestCount:      guestCountClean,
        shotList:        cleanShotList,
        tcAccepted:      agreed,
        pdplConsent:     pdpl,
        whatsappOptIn:   waOptIn,
      });
      setBooked({ id: response.id, ref: response.bookingRef, deposit, total: fullTotal });

      // Generate and save contract. The `pkg` prop here is already activePkg
      // (the selected Ready Package on the Packages tab, or basePkg on the
      // Design Your Package tab — resolved upstream in BookingPage). The
      // editing-tier fields (editedPhotos / editorialPhotos) drive Article
      // IV-bis in the contract (basic vs editorial editing declaration).
      const cHTML = generateContractHTML({
        customerName:    name,
        customerPhone:   normPhone,
        bookingRef:      response.bookingRef,
        bookingId:       response.id,
        contractDate:    new Date().toISOString().split('T')[0],
        eventDate:       form.date,
        eventTime:       form.time || '18:00',
        packageNameAr:   pkg?.name_ar ?? 'الباقة الأساسية',
        packageNameEn:   pkg?.name_en ?? 'Base Package',
        location:        cleanVenue || form.city,
        durationHours:   pkg?.duration_hours ?? 0,
        editedPhotos:    pkg?.edited_photos ?? 0,
        editorialPhotos: pkg?.editorial_photos ?? 0,
        subtotal, vat, total: fullTotal, deposit,
        remaining:       fullTotal - deposit,
        addons:          addonLines.map(l => lang === 'ar' ? l.nameAr : l.nameEn),
        discount:        appliedDiscount && discAmt > 0 ? {
          code:   appliedDiscount.code,
          amount: discAmt,
          kind:   appliedDiscount.kind,
          value:  appliedDiscount.value,
        } : null,
        grossSubtotal:   grossSub,
        noPrint,
        promo:           promoDoc,
      });
      setContractHTML(cHTML);
      saveContract(response.id, response.bookingRef, cHTML);

      // Generate ZATCA-compliant tax invoice
      const invNumber = generateInvoiceNumber();
      const iHTML = generateInvoiceHTML({
        invoiceNumber:  invNumber,
        bookingRef:     response.bookingRef,
        bookingId:      response.id,
        issueDate:      new Date().toISOString(),
        customerName:   name,
        customerPhone:  normPhone,
        packageNameAr:  pkg?.name_ar ?? 'الباقة الأساسية',
        packageNameEn:  pkg?.name_en ?? 'Base Package',
        addons:         addonLines.map(l => ({
          name:  lang === 'ar' ? l.nameAr : l.nameEn,
          price: l.price,
        })),
        subtotal, vat, total: fullTotal,
        paymentMethod:  'pending',
        depositPaid:    0,
        settings,
        discount:       appliedDiscount && discAmt > 0 ? {
          code:   appliedDiscount.code,
          amount: discAmt,
          kind:   appliedDiscount.kind,
          value:  appliedDiscount.value,
        } : null,
        grossSubtotal:  grossSub,
        noPrint,
        promo:          promoDoc,
      });
      setInvoiceHTML(iHTML);
      saveInvoice(response.id, response.bookingRef, invNumber, iHTML, fullTotal);

      // Transition to method chooser (auto-skip to transfer if Moyasar disabled)
      setState(moyasarEnabled ? 'choose' : 'transfer');
    } catch (err) {
      // Comprehensive failure capture — the next failing booking should
      // give us enough to fix the cause in one round-trip. Open the
      // browser console (Inspect → Console) to see the [booking:xxxx]
      // group; the request id matches the Supabase Edge Function log line.
      console.error('[booking:client] handleSubmit caught error:', err);
      if (err && typeof err === 'object') {
        console.error('[booking:client] full error JSON:',
          JSON.stringify(err, Object.getOwnPropertyNames(err), 2));
      }
      console.error('[booking:client] form snapshot at failure:', {
        name, phone: normPhone, email: cleanEmail, date: form.date,
        city: form.city, eventType: eventTypeClean, packageId: pkg?.id,
        subtotal, vat, total: fullTotal,
        addOnIds: Array.from(activeAddons),
        discountCode: appliedDiscount?.code ?? null,
        tcAccepted: agreed, pdplConsent: pdpl, whatsappOptIn: waOptIn,
      });
      setState('error');
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'booking_unavailable') {
        setErrMsg(tx(lang,
          'عذراً، تعذّر إتمام الحجز حالياً. يُرجى التواصل معنا مباشرةً عبر واتساب.',
          'Sorry, booking is temporarily unavailable. Please contact us directly via WhatsApp.'
        ));
      } else {
        setErrMsg(tx(lang,'حدث خطأ: ','Error: ') + msg);
      }
    } finally {
      submittingRef.current = false;
    }
  }

  const lbl: React.CSSProperties = { display:'block', fontSize:'0.8rem', fontWeight:500,
    color: T.mocha, marginBottom:'6px', fontFamily:'Tajawal,sans-serif' };
  const grp: React.CSSProperties = { display:'flex', flexDirection:'column' };

  return (
    <div
      className="atema-modal open"
      onClick={() => {
        // Tapping the backdrop must NOT cancel the booking — that would wipe
        // everything the bride has typed. On mobile a tap outside an input is
        // how you dismiss the keyboard, so we only blur the focused field
        // here. Closing is deliberate, via the ✕ button in the header.
        if (typeof document !== 'undefined') {
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }}
    >
      <div className="atema-modal-box" onClick={e => e.stopPropagation()}
        style={{ direction: lang==='ar'?'rtl':'ltr', fontFamily:'Tajawal,sans-serif' }}>

        {isPaymentStage && booked ? (
          <>
            {/* Payment header — booking ref + back/close */}
            <div style={{ padding:'14px 22px', borderBottom:`1px solid rgba(214,191,163,0.2)`,
              display:'flex', justifyContent:'space-between', alignItems:'center', background: getBookingPalette(activeTheme).rowAlt }}>
              <div style={{ display:'flex', alignItems:'center', gap:'10px' }}>
                {(state === 'card' || (state === 'transfer' && moyasarEnabled)) && (
                  <button onClick={() => setState('choose')}
                    style={{ background:'none', border:`1px solid ${T.sand}`, borderRadius:'8px',
                      padding:'5px 10px', cursor:'pointer', color: T.taupe, fontSize:'0.72rem',
                      fontFamily:'Tajawal,sans-serif' }}>
                    {tx(lang,'← رجوع','← Back')}
                  </button>
                )}
                <div>
                  <div style={{ fontSize:'0.65rem', color: T.taupe, letterSpacing:'0.08em' }}>
                    {tx(lang,'رقم الحجز','BOOKING REF')}
                  </div>
                  <div style={{ fontFamily:"'Cormorant Garamond',serif", color: T.gold, fontSize:'0.95rem' }}>
                    {booked.ref}
                  </div>
                </div>
              </div>
              <button onClick={onClose} style={{ background:'none', border:'none',
                cursor:'pointer', color: T.taupe, padding:'4px' }}>
                <X size={18} />
              </button>
            </div>

            {state === 'choose' && (
              <PaymentMethodChooser
                lang={lang}
                depositSAR={booked.deposit}
                moyasarEnabled={moyasarEnabled}
                transferEnabled={settings.payment_transfer_enabled}
                onlineSubtitle={onlineSubtitle}
                onSelect={(m) => setState(m === 'card' ? 'card' : 'transfer')}
              />
            )}

            {state === 'card' && (
              <div style={{ padding:'18px 24px 24px' }}>
                <div style={{ marginBottom:'14px' }}>
                  <div style={{ fontFamily:"'Amiri',serif", fontSize:'1.1rem', color: T.coffee }}>
                    {tx(lang,'الدفعة الأولى','Deposit Payment')}
                  </div>
                  <div style={{ fontSize:'0.76rem', color: T.taupe, marginTop:'2px' }}>
                    {tx(lang,'٥٠٪ من الإجمالي لتأكيد الحجز','50% of total to confirm your booking')}
                    {' — '}
                    <strong style={{ color: T.gold, fontFamily:"'Cormorant Garamond',serif" }}>
                      {booked.deposit.toLocaleString()} {lang==='ar'?'ر.س':'SAR'}
                    </strong>
                  </div>
                </div>
                <MoyasarForm
                  depositSAR={booked.deposit}
                  description={`${tx(lang,'دفعة أولى — ATEMA Studio','Deposit — ATEMA Studio')} (${booked.ref})`}
                  bookingRef={booked.ref}
                  bookingId={booked.id}
                  lang={lang}
                  allowedMethods={onlineMethodKeys}
                />
              </div>
            )}

            {state === 'transfer' && (
              <BankTransferPayment
                lang={lang}
                bookingRef={booked.ref}
                bookingId={booked.id}
                depositSAR={booked.deposit}
                totalSAR={booked.total}
                contractHTML={contractHTML}
                invoiceHTML={invoiceHTML}
                onClose={onClose}
              />
            )}
          </>
        ) : (
          <>
            {/* Header */}
            <div style={{ padding:'20px 24px 16px', borderBottom:`1px solid rgba(214,191,163,0.18)`,
              display:'flex', justifyContent:'space-between', alignItems:'center' }}>
              <div>
                <div style={{ fontFamily:"'Amiri',serif", fontSize:'1.15rem', color: T.coffee }}>
                  {tx(lang,'تفاصيل الحجز','Booking Details')}
                </div>
                {pkg && <div style={{ fontSize:'0.78rem', color: T.taupe, marginTop:'2px' }}>
                  {lang==='ar' ? pkg.name_ar : pkg.name_en} — {total.toLocaleString()} {lang==='ar'?'ر.س':'SAR'}
                </div>}
              </div>
              <button onClick={onClose} style={{ background:'none', border:'none',
                cursor:'pointer', color: T.taupe, padding:'4px' }}>
                <X size={18} />
              </button>
            </div>

            {/* Form */}
            <div style={{ padding:'22px 24px' }}>
              {/* ── Audit append (2026-05): female-photographer reassurance ──
                  HomePage already foregrounds the all-female team, but at
                  the booking-form moment — when the bride is about to
                  hand over personal info — Persona 5 specifically called
                  for an in-flow trust cue. Slim, calm, no exclamation. */}
              <div style={{
                background: 'var(--a-surface-alt)',
                border: '1px solid var(--a-border)',
                borderRadius: '10px',
                padding: '12px 14px',
                marginBottom: '18px',
                fontFamily: lang === 'ar' ? "'Tajawal', sans-serif" : 'inherit',
                fontSize: '0.78rem',
                color: 'var(--a-text-soft)',
                lineHeight: 1.6,
                textAlign: lang === 'ar' ? 'right' : 'left',
              }}>
                <span style={{ color: 'var(--a-gold)', fontWeight: 600 }}>
                  {tx(lang,'فريق نسائي بالكامل · ','All-female team · ')}
                </span>
                {tx(lang,
                  'تصوير، مونتاج، وتنسيق — يومك في أيدٍ تفهمه بهدوء وخصوصية.',
                  'photography, editing, and styling — your day in hands that hold it quietly and discreetly.')}
              </div>

              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'16px', marginBottom:'14px' }}>
                <div style={grp}>
                  <label style={lbl} htmlFor="bf-name">{tx(lang,'الاسم الكامل *','Full Name *')}</label>
                  <input id="bf-name" className="atema-input" value={form.name}
                    maxLength={120}
                    onChange={e => set('name', e.target.value)}
                    placeholder={tx(lang,'اسمك الكريم','Your name')} />
                </div>
                <div style={grp}>
                  <label style={lbl} htmlFor="bf-phone">{tx(lang,'رقم الجوال *','Mobile *')}</label>
                  <input id="bf-phone" className="atema-input atema-input-ltr" type="tel" value={form.phone}
                    maxLength={20} inputMode="tel" autoComplete="tel"
                    onChange={e => set('phone', e.target.value)} placeholder="+966 5X XXX XXXX" />
                </div>
                <div style={grp}>
                  <label style={lbl} htmlFor="bf-email">
                    {emailRequired ? tx(lang,'البريد الإلكتروني *','Email *') : tx(lang,'البريد الإلكتروني','Email')}
                  </label>
                  <input id="bf-email" className="atema-input atema-input-ltr" type="email" value={form.email}
                    maxLength={254} autoComplete="email" required={emailRequired}
                    aria-required={emailRequired}
                    onChange={e => set('email', e.target.value)} placeholder="you@email.com" />
                  {emailRequired && (
                    <div style={{ fontSize:'0.7rem', color:'var(--a-text-muted)', marginTop:'5px', lineHeight:1.7 }}>
                      {tx(lang,
                        'يصلكِ عليه العقد والفاتورة ورابط إدارة الحجز.',
                        'Your contract, invoice and booking-management link are sent here.')}
                    </div>
                  )}
                </div>
                <div style={grp}>
                  <label style={lbl}>{tx(lang,'تاريخ المناسبة *','Event Date *')}</label>
                  <DatePicker lang={lang} value={form.date}
                    onChange={v => set('date', v)}
                    placeholder={tx(lang,'اختاري التاريخ','Select date')} />
                </div>
                <div style={grp}>
                  <label style={lbl}>{tx(lang,'وقت البدء','Start Time')}</label>
                  <input className="atema-input atema-input-ltr" type="time" value={form.time}
                    onChange={e => set('time', e.target.value)} />
                </div>
                <div style={grp}>
                  <label style={lbl}>{tx(lang,'المدينة *','City *')}</label>
                  <select className="atema-input" value={form.city}
                    onChange={e => set('city', e.target.value)}>
                    <option value="">{tx(lang,'اختاري المدينة','Select city')}</option>
                    {CITIES.map(c => (
                      <option key={c.value} value={c.value}>
                        {lang==='ar' ? c.ar : c.en}
                      </option>
                    ))}
                  </select>
                </div>

                {/* ── Audit append (2026-05): shoot logistics ────────────────
                    event_type lightly personalises the studio's prep — a
                    wedding needs different staffing/timing than a portrait
                    or a product shoot. */}
                <div style={grp}>
                  <label style={lbl} htmlFor="bf-event-type">
                    {tx(lang,'نوع المناسبة *','Event Type *')}
                  </label>
                  <select id="bf-event-type" className="atema-input" value={form.eventType}
                    onChange={e => set('eventType', e.target.value)}>
                    <option value="">{tx(lang,'اختاري نوع المناسبة','Select event type')}</option>
                    <option value="wedding">{tx(lang,'حفل زفاف','Wedding')}</option>
                    <option value="engagement">{tx(lang,'خطوبة / ملكة','Engagement')}</option>
                    <option value="portrait">{tx(lang,'جلسة شخصية','Portrait Session')}</option>
                    <option value="corporate">{tx(lang,'فعالية شركات','Corporate Event')}</option>
                    <option value="product">{tx(lang,'تصوير منتجات','Product Shoot')}</option>
                    <option value="real_estate">{tx(lang,'عقاري','Real Estate')}</option>
                    <option value="industrial">{tx(lang,'صناعي','Industrial')}</option>
                    <option value="other">{tx(lang,'أخرى','Other')}</option>
                  </select>
                </div>

                <div style={grp}>
                  <label style={lbl} htmlFor="bf-guests">
                    {tx(lang,'العدد التقريبي للضيوف','Approximate Guest Count')}
                  </label>
                  <input id="bf-guests" className="atema-input atema-input-ltr" type="number"
                    inputMode="numeric" min={0} max={5000} value={form.guestCount}
                    onChange={e => set('guestCount', e.target.value)}
                    placeholder={tx(lang,'مثلاً 200','e.g. 200')} />
                </div>
              </div>

              <div style={{ marginBottom:'14px' }}>
                <label style={lbl} htmlFor="bf-venue">{tx(lang,'اسم القاعة / المكان','Venue Name')}</label>
                <input id="bf-venue" className="atema-input" value={form.venue}
                  maxLength={200}
                  onChange={e => set('venue', e.target.value)}
                  placeholder={tx(lang,'اسم القاعة والعنوان','Venue name and address')} />
              </div>

              {/* ── Audit append (2026-05): optional must-have shot list ───
                  Helps the photographer pre-script the day — bride with
                  grandmother, ring close-up, first-look, etc. */}
              <div style={{ marginBottom:'14px' }}>
                <label style={lbl} htmlFor="bf-shotlist">
                  {tx(lang,'لقطات مرغوبة (اختياري)','Must-Have Shots (optional)')}
                </label>
                <textarea id="bf-shotlist" className="atema-input" rows={2} value={form.shotList}
                  maxLength={2000}
                  onChange={e => set('shotList', e.target.value)}
                  placeholder={tx(lang,
                    'مثل: العروس مع جدتها، لقطة قريبة للخاتم، عائلة العريس...',
                    'e.g. bride with grandmother, ring close-up, groom\'s family group...')}
                  style={{ resize:'vertical' }} />
              </div>

              <div style={{ marginBottom:'18px' }}>
                <label style={lbl} htmlFor="bf-notes">{tx(lang,'طلبات خاصة أو ملاحظات','Special Requests')}</label>
                <textarea id="bf-notes" className="atema-input" rows={3} value={form.notes}
                  maxLength={2000}
                  onChange={e => set('notes', e.target.value)}
                  placeholder={tx(lang,'أي تفاصيل تودّين مشاركتها...','Any details you\'d like to share...')}
                  style={{ resize:'vertical' }} />
              </div>

              {/* Consents */}
              <div style={{ background:'rgba(201,179,147,0.07)',
                border:'1px solid rgba(201,179,147,0.18)', borderRadius:'10px',
                padding:'14px 16px', marginBottom:'18px', display:'flex', flexDirection:'column', gap:'12px' }}>
                <label className="check-row" style={{ alignItems:'flex-start' }}>
                  <input type="checkbox" checked={agreed} onChange={e => { setErrMsg(''); setAgreed(e.target.checked); }}
                    style={{ marginTop:'3px', flexShrink:0 }} />
                  <span style={{ fontSize:'0.78rem', color: T.mocha, lineHeight:1.7 }}>
                    {tx(lang,'أوافق على ','I agree to the ')}<button type="button"
                      onClick={() => setPopup('terms')}
                      style={{ background:'none', border:'none', cursor:'pointer', padding:0,
                        color: T.gold, fontSize:'0.78rem', fontWeight:600, fontFamily:'inherit',
                        textDecoration:'underline', lineHeight:1.7 }}>
                      {tx(lang,'الشروط والأحكام','Terms & Conditions')}
                    </button>
                    {tx(lang,' — الدفعة الأولى ٥٠٪ غير مستردة',' — 50% deposit is non-refundable')}
                  </span>
                </label>
                <label className="check-row" style={{ alignItems:'flex-start' }}>
                  <input type="checkbox" checked={pdpl} onChange={e => { setErrMsg(''); setPdpl(e.target.checked); }}
                    style={{ marginTop:'3px', flexShrink:0 }} />
                  <span style={{ fontSize:'0.78rem', color: T.mocha, lineHeight:1.7 }}>
                    {tx(lang,'أوافق على ','I consent to ')}<button type="button"
                      onClick={() => setPopup('privacy')}
                      style={{ background:'none', border:'none', cursor:'pointer', padding:0,
                        color: T.gold, fontSize:'0.78rem', fontWeight:600, fontFamily:'inherit',
                        textDecoration:'underline', lineHeight:1.7 }}>
                      {tx(lang,'سياسة الخصوصية وحماية البيانات (PDPL)','Privacy & Data Protection (PDPL)')}
                    </button>
                  </span>
                </label>

                {/* ── Audit append (2026-05): separate WhatsApp opt-in ─────
                    PDPL requires marketing consent to be explicit and
                    revocable. Bundling it with general consent (above)
                    would be a compliance bug. Default unchecked — bride
                    must opt in deliberately. */}
                <label className="check-row" style={{ alignItems:'flex-start' }}>
                  <input type="checkbox" checked={waOptIn}
                    onChange={e => setWaOptIn(e.target.checked)}
                    style={{ marginTop:'3px', flexShrink:0 }} />
                  <span style={{ fontSize:'0.78rem', color: T.mocha, lineHeight:1.7 }}>
                    {tx(lang,
                      'أوافق على استلام تذكيرات وتحديثات الحجز عبر واتساب (اختياري — يمكن إيقافه في أي وقت)',
                      'I agree to receive booking reminders and updates via WhatsApp (optional — can be revoked at any time)'
                    )}
                  </span>
                </label>
              </div>

              {errMsg && (
                <div role="alert" aria-live="polite"
                  style={{ background:'#fff5f5', border:'1px solid #fecaca',
                  borderRadius:'8px', padding:'10px 14px', marginBottom:'14px',
                  fontSize:'0.8rem', color:'#dc2626', fontFamily:'Tajawal,sans-serif' }}>
                  {errMsg}
                </div>
              )}

              <button className="btn-primary" onClick={handleSubmit}
                disabled={state==='loading'}>
                {state==='loading'
                  ? <span style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:'8px' }}>
                      <Loader2 size={16} style={{ animation:'spin 1s linear infinite' }} />
                      {tx(lang,'جارٍ تسجيل الحجز...','Registering booking...')}
                    </span>
                  : tx(lang,'التالي: الدفع ←','Next: Payment →')}
              </button>

              {/* Deposit note */}
              <p style={{ textAlign:'center', fontSize:'0.72rem', color: T.taupe,
                marginTop:'10px', fontFamily:'Tajawal,sans-serif', lineHeight:1.6 }}>
                {tx(lang,
                  'ستُطالَب بدفع ٥٠٪ كدفعة أولى لتأكيد الحجز',
                  'You will pay a 50% deposit to confirm your booking')}
              </p>
            </div>
          </>
        )}
      </div>

      {/* Legal popups */}
      {popup === 'terms'   && <LegalPopup title="الشروط والأحكام" htmlContent={TC_CONTENT}   onClose={() => { setPopup(null); setErrMsg(''); setAgreed(true); }} />}
      {popup === 'privacy' && <LegalPopup title="سياسة الخصوصية وحماية البيانات" htmlContent={PDPL_CONTENT} onClose={() => { setPopup(null); setErrMsg(''); setPdpl(true); }} />}
    </div>
  );
}

// ── Main BookingPage ──────────────────────────────────────────────────────────
export default function BookingPage() {
  const theme = useTheme();
  syncT(theme);                                       // keep module-level T in sync
  const location = useLocation();
  const { isMobile } = useBreakpoint();
  const { packages, loading: pkgLoading } = usePackagesData();
  const { addons } = useAddonsData();
  const { settings } = useAppSettings();
  const vatEnabled = settings.vat_enabled;
  // «هدية من أتيما» — resolved once; fails closed (no offer) until settings load.
  const promo: Promo = { pct: effectivePromoPercent(settings), min: promoMinPrice(settings) };
  // Shared lang preference (persists across pages via localStorage + RTL/LTR sync)
  const { lang, setLang } = useLang();
  // Initial tab can be pre-selected via navigation state (e.g. the homepage
  // promotion modal routes to /book with state.tab === 'custom').
  const initialTab: 'packages' | 'custom' =
    (location.state as { tab?: 'packages' | 'custom' } | null)?.tab === 'custom'
      ? 'custom' : 'packages';
  const [activeTab,      setActiveTab]      = useState<'packages' | 'custom'>(initialTab);
  // Audit append (2026-05): card vs compare view. Cards remain default;
  // the comparison view is opt-in and never the entry experience.
  const [viewMode,       setViewMode]       = useState<'cards' | 'compare'>('cards');
  const [selectedPkg,    setSelectedPkg]    = useState<number | null>(null);
  const [detailPkg,      setDetailPkg]      = useState<Package | null>(null);
  const [activeAddons,   setActiveAddons]   = useState<Set<string>>(new Set());
  const [hourQtys,       setHourQtys]       = useState<Record<string, number>>({});
  const [showForm,       setShowForm]       = useState(false);
  const [stickyShow,     setStickyShow]     = useState(false);
  const [appliedDiscount, setAppliedDiscount] = useState<AppliedDiscountState | null>(null);
  // «بدون طباعة» — she keeps the coverage and the full digital delivery but
  // declines the printed album, for a fixed amount off the package price.
  // Offered only by the tiers that carry no_print_enabled (الكلاسيكية +
  // الملكية). Display only: the server recomputes the real total from the
  // package row, exactly as it does for the price itself.
  const [noPrint, setNoPrint] = useState(false);

  // Ready Packages tab: every active package EXCEPT the Custom Foundation
  // (the singleton that the "Design Your Package" tab uses as its base).
  // See migrations-2026-05-custom-base.sql for the data contract.
  const activePackages = packages.filter(p => p.active && !p.is_custom_base);

  // Auto-select the most popular (or first) package once data loads.
  // Skip the cheapest active row — that's the Customise-tab base, not a
  // predefined offering, so it should never be the default selection.
  useEffect(() => {
    if (activePackages.length === 0 || selectedPkg !== null) return;
    const base = [...activePackages].sort((a, b) => a.price - b.price)[0];
    const pool = activePackages.filter(p => p.id !== base?.id);
    const choice = pool.find(p => p.is_popular) ?? pool[0] ?? base;
    if (choice) setSelectedPkg(choice.id);
  }, [activePackages, selectedPkg]);

  // Switching tiers clears the choice: «بدون طباعة» belongs to the package
  // she was looking at, and a tier that doesn't offer it must never carry the
  // flag into the booking (the server would ignore it anyway, and then her
  // screen and her invoice would disagree).
  useEffect(() => { setNoPrint(false); }, [selectedPkg]);

  // ── Packages tab totals ────────────────────────────────────────────────────
  const pkg      = activePackages.find(p => p.id === selectedPkg);

  // ── «بدون طباعة» — offered only by the tiers that carry it ──
  // One panel for the chosen tier, not one per card: asking six times at once
  // is noise, not choice. It opens right after the chosen card (mobile) or
  // that card's row (two-column desktop), so adding or re-ordering packages
  // can never wedge another tier between the choice and its package.
  const selectedIdx = activePackages.findIndex(p => p.id === selectedPkg);
  const albumChoiceAfter = selectedIdx < 0 ? -1
    : isMobile ? selectedIdx
    : Math.min(selectedIdx | 1, activePackages.length - 1);
  // Priced through grossForPackage, gift included, so the panel agrees with
  // the card above it and the total below.
  const albumPrice = (withoutPrint: boolean) => grossForPackage({
    price: pkg?.price ?? 0,
    noPrint: withoutPrint,
    noPrintEnabled: pkg?.no_print_enabled,
    noPrintDiscount: pkg?.no_print_discount,
    promoPercent: promo.pct,
    promoMinPrice: promo.min,
  });
  const albumChoice = pkg?.no_print_enabled && (pkg.no_print_discount ?? 0) > 0 ? (
      <div className="fade-up" style={{
        gridColumn:'1/-1', padding: isMobile ? '18px' : '20px 24px',
        borderRadius:'14px', background:'var(--a-surface)',
        border:`1px solid ${noPrint ? T.sand : 'var(--a-border)'}`,
        boxShadow: noPrint ? '0 6px 24px rgba(168,139,95,0.14)' : 'none',
        transition:'all 0.3s',
      }}>
        <div style={{ fontFamily:"'Amiri',serif", fontSize:'1rem',
          color: T.coffee, marginBottom:'6px' }}>
          {tx(lang,'الألبوم المطبوع','The printed album')}
          <span style={{ color: T.gold }}> · {tx(lang, pkg.name_ar, pkg.name_en)}</span>
        </div>
        <p style={{ fontFamily: lang==='ar'?'Tajawal':'Inter',
          fontSize:'0.8rem', color: T.taupe, lineHeight:1.85, margin:'0 0 14px' }}>
          {tx(lang,
            'صوركِ تصلكِ كاملةً عبر رابط المعرض الخاص في الحالتين. الألبوم المطبوع تفصيلٌ إضافي — إن اخترتِ الاستغناء عنه، يُخصم مقابله من قيمة الباقة.',
            'Your photographs arrive in full through your private gallery either way. The printed album is an added ritual — decline it and its cost comes off the package.')}
        </p>
        <div style={{ display:'flex', gap:'10px', flexWrap:'wrap' }}>
          {([false, true] as const).map(opt => {
            const on = noPrint === opt;
            return (
              <button key={String(opt)} type="button" onClick={() => setNoPrint(opt)}
                style={{
                  flex:'1 1 200px', textAlign:'start', cursor:'pointer',
                  padding:'12px 14px', borderRadius:'10px',
                  border:`1.5px solid ${on ? T.sand : 'var(--a-border)'}`,
                  background: on ? 'rgba(168,139,95,0.10)' : 'transparent',
                  fontFamily: lang==='ar'?'Tajawal':'Inter',
                  transition:'all 0.2s',
                }}>
                <div style={{ fontSize:'0.84rem', fontWeight:600,
                  color: on ? T.gold : T.mocha, marginBottom:'3px' }}>
                  {opt
                    ? tx(lang,'بدون طباعة','Without printing')
                    : tx(lang,'مع الألبوم المطبوع','With the printed album')}
                </div>
                <div style={{ fontSize:'0.75rem', color: T.taupe }}>
                  {opt
                    ? `− ${(pkg.no_print_discount ?? 0).toLocaleString()} ${tx(lang,'ر.س','SAR')} · ${albumPrice(true).toLocaleString()} ${tx(lang,'ر.س','SAR')}`
                    : `${albumPrice(false).toLocaleString()} ${tx(lang,'ر.س','SAR')}`}
                </div>
              </button>
            );
          })}
        </div>
        {noPrint && (
          <p style={{ fontFamily: lang==='ar'?'Tajawal':'Inter', fontSize:'0.72rem',
            color: T.taupe, lineHeight:1.7, margin:'12px 0 0' }}>
            {tx(lang,
              'يُذكر هذا الاختيار صراحةً في العقد والفاتورة، ولن يُرسَل رابط اختيار صور الألبوم. يمكنكِ طلب الطباعة لاحقاً كخدمة مستقلة.',
              'This choice is stated in your contract and invoice, and no album-selection link is sent. Printing can be arranged later as a separate service.')}
          </p>
        )}
      </div>
  ) : null;

  // The panel moves with the selection, so a card below it would jump under
  // the bride's finger. Pin the tapped card to where it was on screen.
  const pinnedCard = useRef<{ id: number; top: number } | null>(null);
  const selectPackage = (id: number) => {
    const el = document.getElementById(`pkg-card-${id}`);
    pinnedCard.current = el ? { id, top: el.getBoundingClientRect().top } : null;
    setSelectedPkg(id);
  };
  useLayoutEffect(() => {
    const pin = pinnedCard.current;
    pinnedCard.current = null;
    const el = pin && document.getElementById(`pkg-card-${pin.id}`);
    if (!pin || !el) return;
    const shift = el.getBoundingClientRect().top - pin.top;
    if (shift) window.scrollBy({ top: shift, behavior: 'instant' });
  }, [selectedPkg]);
  const addTotal = addons.reduce((s, a) => {
    if (isHourAddon(a)) return s + a.price * (hourQtys[a.id] ?? 0);
    return activeAddons.has(a.id) ? s + a.price : s;
  }, 0);
  // The selected tier's own contribution, after «بدون طباعة» if she took it.
  // grossForPackage is the same function the create-booking Edge Function
  // calls, so the number she reads here and the number she is charged come
  // from one implementation.
  const pkgGross = grossForPackage({
    price: pkg?.price ?? 0,
    noPrint,
    noPrintEnabled: pkg?.no_print_enabled,
    noPrintDiscount: pkg?.no_print_discount,
    promoPercent: promo.pct, promoMinPrice: promo.min,
  });
  const grossSubtotal = pkgGross + addTotal;
  // Re-validate the applied discount when the basket changes — if the new
  // subtotal drops below min_subtotal, the discount is invalidated.
  const discountAmount = appliedDiscount
    ? Math.min(appliedDiscount.amount, grossSubtotal)
    : 0;
  const subtotal = Math.max(0, grossSubtotal - discountAmount);
  const vat      = computeVat(subtotal, vatEnabled);
  const total    = subtotal + vat;

  const setHourQty  = (id: string, q: number) => setHourQtys(prev => ({ ...prev, [id]: Math.max(0, q) }));
  const toggleAddon = (id: string) => setActiveAddons(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // Addon lines for SummaryPanel
  const addonLines: AddonLine[] = addons.flatMap(a => {
    if (isHourAddon(a)) {
      const qty = hourQtys[a.id] ?? 0;
      return qty > 0 ? [{ id: a.id, nameAr: `${a.name_ar} × ${qty}`, nameEn: `${a.name_en} × ${qty}`, price: a.price * qty }] : [];
    }
    return activeAddons.has(a.id) ? [{ id: a.id, nameAr: a.name_ar, nameEn: a.name_en, price: a.price }] : [];
  });

  // ── Custom tab totals ──────────────────────────────────────────────────────
  // The Custom Foundation is a distinct singleton (is_custom_base = true),
  // NOT just the cheapest Ready Package. Falls back to cheapest active for
  // safety if the migration hasn't been run yet against this DB.
  const basePkg        = packages.find(p => p.active && p.is_custom_base)
                       ?? [...activePackages].sort((a, b) => a.price - b.price)[0];
  // Through grossForPackage so the custom tab can't disagree with the server
  // if the owner ever lowers the gift threshold to the foundation's price.
  const customGrossSubtotal = grossForPackage({
    price: basePkg?.price ?? 0, promoPercent: promo.pct, promoMinPrice: promo.min,
  }) + addTotal;
  const customDiscountAmount = appliedDiscount
    ? Math.min(appliedDiscount.amount, customGrossSubtotal)
    : 0;
  const customSubtotal = Math.max(0, customGrossSubtotal - customDiscountAmount);
  const customVat      = computeVat(customSubtotal, vatEnabled);
  const customTotal    = customSubtotal + customVat;

  // ── Patch H-7: re-validate the applied discount whenever the basket
  // changes. Without this, a percent code applied on a larger subtotal
  // keeps its cached absolute SAR amount, so shrinking the basket
  // converts e.g. 25% off into 50%+ off. The preview RPC is cheap and
  // anon-allowed. We use the active tab's gross subtotal as the source.
  const activeGrossForReval = activeTab === 'packages' ? grossSubtotal : customGrossSubtotal;
  useEffect(() => {
    if (!appliedDiscount) return;
    if (activeGrossForReval <= 0) return;
    let cancelled = false;
    (async () => {
      const r = await previewDiscountCode(appliedDiscount.code, activeGrossForReval);
      if (cancelled) return;
      if (r.reason !== 'ok' || r.appliedAmount <= 0 || !r.appliedKind) {
        // Code is no longer valid for this basket — clear it (DiscountInput
        // will re-surface, the bride can re-apply or pick another).
        setAppliedDiscount(null);
        return;
      }
      // Only update if anything changed (avoid a render loop).
      if (
        r.appliedAmount    !== appliedDiscount.amount
        || r.codeValue      !== appliedDiscount.value
        || r.codeMaxDiscount !== (appliedDiscount.maxDiscount ?? null)
      ) {
        const capped = r.appliedKind === 'percent'
          && r.codeMaxDiscount != null
          && r.appliedAmount >= r.codeMaxDiscount;
        setAppliedDiscount({
          code:        appliedDiscount.code,
          amount:      r.appliedAmount,
          kind:        r.appliedKind,
          value:       r.codeValue ?? appliedDiscount.value,
          maxDiscount: r.codeMaxDiscount,
          capped,
        });
      }
    })();
    return () => { cancelled = true; };
  // We intentionally exclude `appliedDiscount` from deps to avoid loops —
  // the basket-change signal lives in activeGrossForReval. Re-eval also
  // fires when the bride switches between packages and custom tabs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGrossForReval, appliedDiscount?.code]);

  // Active pkg + totals for the currently visible tab (used by modal & sticky bar)
  const activePkg      = activeTab === 'packages' ? pkg   : basePkg;
  const activeTotal    = activeTab === 'packages' ? total : customTotal;
  const activeAddonSet = activeAddons;

  // Hide add-ons that are already bundled into the selected package's price
  // (declared via packages.included_addon_ids — see migrations-2026-05-
  // included-addons.sql). Prevents double-charging customers for services
  // they've already paid for. On the Custom Foundation tab the included
  // set is empty by design, so every add-on stays visible.
  const includedAddonIds = new Set(activePkg?.included_addon_ids ?? []);
  const visibleAddons    = addons.filter(a => !includedAddonIds.has(a.id));

  useEffect(() => {
    const onScroll = () => setStickyShow(window.scrollY > 380);
    window.addEventListener('scroll', onScroll, { passive:true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const isRTL = lang === 'ar';

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'}
      style={{ minHeight:'100vh', background: T.pearl,
        fontFamily: isRTL ? "'Tajawal', sans-serif" : "'Inter', sans-serif",
        color: T.coffee, overflowX:'hidden' }}>

      {/* Shared site nav (Home / Portfolio / Journal / Packages / Atelier
          + lang toggle) — sticky, solid-on-scroll for this action-oriented page. */}
      <SiteHeader lang={lang} setLang={setLang} solidOnScroll />

      {/* ── HERO ── */}
      <section style={{
        background: getBookingPalette(activeTheme).heroGrad,
        minHeight:'320px', position:'relative', overflow:'hidden',
        paddingTop: '72px',   // clear the fixed SiteHeader
      }}>
        {/* Grain overlay */}
        <div style={{ position:'absolute', inset:0, opacity:0.03,
          backgroundImage:"url(\"data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")",
          backgroundSize:'180px' }} />

        {/* Hero content */}
        <div style={{ position:'relative', zIndex:10, display:'flex', flexDirection:'column',
          alignItems:'center', textAlign:'center',
          padding: isMobile ? '24px 20px 40px' : '32px 40px 52px' }}>

          <p style={{ fontFamily:"'Tajawal',sans-serif", fontSize:'0.7rem',
            letterSpacing:'0.28em', color:'var(--a-gold)', marginBottom:'12px',
            textTransform:'uppercase', opacity:0.9 }}>
            {tx(lang,'احجزي جلستك','Book Your Session')}
          </p>

          <div className="atema-wordmark" style={{ fontSize: isMobile?'2.2rem':'3.2rem' }}>
            ATEMA
          </div>
          <div className="atema-sub" style={{ marginTop:'4px' }}>S T U D I O</div>

          <p style={{ fontFamily:"'Amiri',serif", color:'var(--a-text)',
            fontSize: isMobile?'0.95rem':'1.05rem', lineHeight:1.9, marginTop:'20px',
            maxWidth:'420px' }}>
            {tx(lang,'لحظات تستحق أن تُخلَّد','Moments worth immortalising')}
          </p>

          <p style={{ fontFamily:"'Tajawal',sans-serif", fontSize:'0.82rem',
            color:'var(--a-text-soft)', lineHeight:1.8, maxWidth:'360px',
            textAlign:'center', marginTop:'8px' }}>
            {tx(lang,
              'جلسات تصوير احترافية تُصاغ بهدوء وذوق — اختاري باقتك وأضيفي ما يكمل رؤيتكِ',
              'Professional photography sessions crafted with care — choose your package and personalise your experience')}
          </p>

          {/* Step dots */}
          <div style={{ display:'flex', alignItems:'center', gap:'6px', marginTop:'22px' }}>
            {['','',''].map((_, i) => (
              <div key={i} style={{ display:'flex', alignItems:'center', gap:'6px' }}>
                <div style={{ width:'8px', height:'8px', borderRadius:'50%',
                  background: i===0 ? T.gold : 'var(--a-border-strong)',
                  transform: i===0 ? 'scale(1.5)' : 'scale(1)', transition:'all 0.35s' }} />
                {i < 2 && <div style={{ width:'32px', height:'1px', background:'var(--a-border)' }} />}
              </div>
            ))}
          </div>
          <p style={{ fontSize:'0.68rem', color:'var(--a-text-muted)',
            letterSpacing:'0.14em', marginTop:'8px', fontFamily:"'Tajawal',sans-serif" }}>
            {tx(lang,'الباقة · الإضافات · تفاصيلك','Package · Add-ons · Details')}
          </p>
        </div>
      </section>

      {/* ── MAIN CONTENT ── */}
      <section style={{ padding: isMobile?'40px 0 36px':'52px 0 48px' }}>
        <div style={{ maxWidth:'1160px', margin:'0 auto', padding:'0 20px' }}>

          {/* ── TAB BAR ── */}
          <div style={{ display:'flex', justifyContent:'center', marginBottom:'40px' }}>
            <div style={{
              display:'inline-flex', background:'var(--a-surface-alt)',
              borderRadius:'12px', padding:'4px',
              border:'1px solid var(--a-border)',
              boxShadow:'0 2px 12px rgba(0,0,0,0.18)',
              gap:'4px',
            }}>
              {([
                { key:'packages', ar:'الباقات الجاهزة',    en:'Ready Packages'       },
                { key:'custom',   ar:'صمّمي باقتك',         en:'Design Your Package'  },
              ] as const).map(tab => (
                <button key={tab.key} onClick={() => setActiveTab(tab.key)} style={{
                  padding: isMobile ? '9px 18px' : '10px 28px',
                  borderRadius:'9px', border:'none', cursor:'pointer',
                  fontFamily: lang==='ar'?'Tajawal':'Inter',
                  fontSize: isMobile ? '0.82rem' : '0.88rem',
                  fontWeight: activeTab === tab.key ? 600 : 400,
                  transition:'all 0.22s',
                  background: activeTab === tab.key
                    ? getBookingPalette(activeTheme).tabActiveGrad
                    : 'transparent',
                  color: activeTab === tab.key
                    ? getBookingPalette(activeTheme).tabActiveText
                    : T.taupe,
                  boxShadow: activeTab === tab.key ? '0 2px 10px rgba(26,26,26,0.18)' : 'none',
                }}>
                  {lang==='ar' ? tab.ar : tab.en}
                </button>
              ))}
            </div>
          </div>

          {/* ── TAB: READY PACKAGES ── */}
          {activeTab === 'packages' && (<>
          <div style={{ textAlign:'center', marginBottom:'28px' }}>
            <h2 style={{ fontFamily:"'Amiri',serif", fontSize:'clamp(1.3rem,3.5vw,1.9rem)',
              color: T.coffee, margin:0 }}>
              {tx(lang,'اختاري باقتك','Choose Your Package')}
            </h2>
            {vatEnabled && (
              <p style={{ fontSize:'0.82rem', color: T.taupe, marginTop:'8px',
                fontFamily:"'Tajawal',sans-serif" }}>
                {tx(lang,'جميع الأسعار بدون ضريبة القيمة المضافة ١٥٪','All prices exclude 15% VAT')}
              </p>
            )}

            {/* ── Audit append (2026-05): view-mode toggle ────────────────
                Cards remain default. Power users (or brides on desktop
                doing real comparison) can flip to a side-by-side table. */}
            {!pkgLoading && activePackages.length > 1 && (
              <div role="group" aria-label={tx(lang,'طريقة العرض','View mode')}
                style={{
                  display: 'inline-flex',
                  marginTop: '20px',
                  border: '1px solid var(--a-border)',
                  borderRadius: '999px',
                  padding: '3px',
                  background: 'var(--a-surface)',
                }}>
                {([
                  { v: 'cards',   ar: 'بطاقات',    en: 'Cards',   Icon: LayoutGrid },
                  { v: 'compare', ar: 'مقارنة',    en: 'Compare', Icon: Rows3 },
                ] as const).map(opt => {
                  const isActive = viewMode === opt.v;
                  return (
                    <button
                      key={opt.v}
                      type="button"
                      onClick={() => setViewMode(opt.v)}
                      aria-pressed={isActive}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '7px 16px',
                        border: 'none',
                        borderRadius: '999px',
                        cursor: 'pointer',
                        fontFamily: "'Cinzel', serif",
                        fontSize: '0.66rem',
                        letterSpacing: '0.18em',
                        textTransform: 'uppercase',
                        background: isActive ? 'var(--a-gold)' : 'transparent',
                        color:      isActive ? 'var(--a-bg)'   : 'var(--a-text-soft)',
                        transition: 'background 0.2s, color 0.2s',
                      }}
                    >
                      <opt.Icon size={12} aria-hidden />
                      {lang === 'ar' ? opt.ar : opt.en}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Desktop layout: packages + sidebar */}
          <div style={{ display:'flex', gap:'24px', alignItems:'flex-start' }}>
            <div style={{ flex:1, minWidth: 0 }}>
              {viewMode === 'compare' && !pkgLoading ? (
                <div className="fade-up">
                  <PackageComparison
                    packages={activePackages}
                    promoPercent={promo.pct} promoMinPrice={promo.min}
                    lang={lang}
                    vatEnabled={vatEnabled}
                    selectedId={selectedPkg}
                    onSelect={(id) => setSelectedPkg(id)}
                  />
                </div>
              ) : (
              <div style={{
                display:'grid',
                gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, 1fr)',
                gap:'18px',
              }}>
                {pkgLoading ? (
                  <div style={{ gridColumn:'1/-1', textAlign:'center', padding:'60px 0',
                    color: T.taupe, fontFamily:'Tajawal,sans-serif', fontSize:'0.9rem' }}>
                    <Loader2 size={24} color={T.sand} style={{ animation:'spin 1s linear infinite', margin:'0 auto 12px', display:'block' }} />
                    {lang==='ar' ? 'جارٍ التحميل...' : 'Loading packages...'}
                  </div>
                ) : activePackages.map((p, i) => (
                  <Fragment key={p.id}>
                  <div id={`pkg-card-${p.id}`} className="fade-up"
                    style={{ animationDelay: `${i * 0.06}s` }}>
                    <PkgCard pkg={p} lang={lang} promo={promo}
                      selected={selectedPkg === p.id}
                      onSelect={() => selectPackage(p.id)}
                      onDetails={() => setDetailPkg(p)} />
                  </div>
                  {i === albumChoiceAfter && albumChoice}
                  </Fragment>
                ))}
              </div>
              )}

              {viewMode === 'compare' && albumChoice && (
                <div style={{ marginTop:'22px' }}>{albumChoice}</div>
              )}
            </div>

            {/* Desktop sidebar */}
            {!isMobile && (
              <div style={{ width:'300px', flexShrink:0, position:'sticky', top:'20px' }}>
                <SummaryPanel lang={lang} pkg={pkg} addonLines={addonLines} noPrint={noPrint} promo={promo}
                  subtotal={subtotal} vat={vat} total={total} vatEnabled={vatEnabled}
                  grossSubtotal={grossSubtotal}
                  applied={appliedDiscount}
                  onApplyDiscount={setAppliedDiscount}
                  onClearDiscount={() => setAppliedDiscount(null)}
                  onBook={() => setShowForm(true)} />
              </div>
            )}
          </div>
          </>)} {/* end packages tab */}

          {/* ── TAB: DESIGN YOUR PACKAGE ── */}
          {activeTab === 'custom' && (<>
            <div style={{ display:'flex', gap:'24px', alignItems:'flex-start' }}>
              <div style={{ flex:1, minWidth:0 }}>

                {/* Base package card — Design Your Package starts from the
                    lowest-priced active package (Engagement Session by
                    default). Customers were confused when the card said
                    "Base Package" but the summary said "Engagement Session"
                    — they're the same row, just labelled twice. The card
                    now shows both: the editorial "Base Package" eyebrow
                    and the actual package name + photo for clarity. */}
                {basePkg && (() => {
                  const baseVisual = getVisual(basePkg);
                  return (
                  <div style={{ background:'var(--a-surface)', borderRadius:'14px',
                    border:'1px solid var(--a-border-strong)',
                    boxShadow:'0 2px 14px rgba(0,0,0,0.18)', marginBottom:'24px',
                    overflow:'hidden' }}>

                    {/* Photo header — same getVisual() helper used by PkgCard */}
                    <div style={{ position:'relative', height:'180px', overflow:'hidden',
                      background: baseVisual.gradient }}>
                      <picture>
                        <source type="image/webp"
                          srcSet={`${BASE}photos/${baseVisual.photo.replace(/\.[^.]+$/, '.webp')}`} />
                        <img src={`${BASE}photos/${baseVisual.photo}`} alt={basePkg.name_ar}
                          loading="lazy" decoding="async"
                          width={800} height={180}
                          style={{ position:'absolute', inset:0, width:'100%', height:'100%',
                            objectFit:'cover',
                            objectPosition: baseVisual.position }} />
                      </picture>
                      {/* soft bottom overlay so the eyebrow chip sits on calm ink */}
                      <div style={{ position:'absolute', inset:0,
                        background:'linear-gradient(to bottom, transparent 30%, rgba(20,15,10,0.62) 100%)' }} />
                      {/* Eyebrow chip — clarifies this IS the starting tier */}
                      <div style={{ position:'absolute', bottom:'14px',
                        ...(lang === 'ar' ? { right:'16px' } : { left:'16px' }),
                        fontFamily:"'Cinzel', serif",
                        fontSize:'0.62rem', letterSpacing:'0.32em', textTransform:'uppercase',
                        color:'#EFE3D1', background:'rgba(11,11,11,0.55)',
                        backdropFilter:'blur(6px)',
                        border:'1px solid rgba(212,175,122,0.45)',
                        borderRadius:'999px', padding:'4px 12px' }}>
                        {tx(lang,'الباقة الأساسية','Base Package')}
                      </div>
                    </div>

                    {/* Body */}
                    <div style={{ padding:'18px 22px 20px' }}>
                      <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between',
                        gap:'12px', flexWrap:'wrap' }}>
                        <div>
                          {/* Real package name — matches what the summary
                              shows + what gets written to the booking. */}
                          <div style={{ fontFamily:"'Amiri',serif", fontSize:'1.2rem',
                            color: T.coffee, lineHeight:1.25 }}>
                            {basePkg.name_ar}
                          </div>
                          <div style={{ fontFamily:"'Cormorant Garamond',serif", fontWeight:300,
                            fontSize:'0.82rem', letterSpacing:'0.06em', color: T.taupe,
                            marginTop:'2px' }}>
                            {basePkg.name_en}
                          </div>
                          {basePkg.duration_hours > 0 && (
                            <div style={{ fontSize:'0.72rem', color: T.taupe,
                              fontFamily:'Tajawal,sans-serif', marginTop:'6px' }}>
                              {lang==='ar' ? `${hoursAr(basePkg.duration_hours)} من التصوير` : `${basePkg.duration_hours}h session`}
                            </div>
                          )}
                        </div>
                        <div style={{ textAlign: lang==='ar'?'left':'right' }}>
                          {/* "Starts at" framing — explicit on the base so customers
                              understand the price builds up via add-ons. */}
                          <div style={{ fontSize:'0.65rem', letterSpacing:'0.18em',
                            textTransform:'uppercase', color: T.taupe,
                            fontFamily:"'Cinzel', serif", marginBottom:'4px' }}>
                            {tx(lang,'ابتداءً من','Starts at')}
                          </div>
                          <div style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'1.8rem',
                            color: T.gold, lineHeight:1 }}>
                            {basePkg.price.toLocaleString()}
                          </div>
                          <div style={{ fontSize:'0.72rem', color: T.taupe,
                            fontFamily:'Tajawal,sans-serif' }}>
                            {vatEnabled
                              ? (lang==='ar'?'ر.س بدون VAT':'SAR excl. VAT')
                              : (lang==='ar'?'ر.س':'SAR')}
                          </div>
                        </div>
                      </div>
                      {getLocalizedFeatures(basePkg, lang).length > 0 && (
                        <ul style={{ listStyle:'none', padding:0, margin:'14px 0 0',
                          display:'flex', flexDirection:'column', gap:'5px' }}>
                          {getLocalizedFeatures(basePkg, lang).map((f, i) => (
                            <li key={i} style={{ display:'flex', alignItems:'flex-start', gap:'8px',
                              fontSize:'0.8rem', color: T.mocha }}>
                              <span style={{ width:'4px', height:'4px', borderRadius:'50%',
                                background: T.sand, marginTop:'7px', flexShrink:0 }} />
                              {f}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  );
                })()}

                {/* Mobile total for custom tab */}
                {isMobile && (
                  <div style={{ marginTop:'28px', padding:'20px', background: T.cream,
                    borderRadius:'14px', textAlign:'center' }}>
                    <MobileDiscount lang={lang} grossSubtotal={customGrossSubtotal}
                      subtotal={customSubtotal} applied={appliedDiscount}
                      onApply={setAppliedDiscount} onClear={() => setAppliedDiscount(null)} />
                    <div style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'1.6rem',
                      color: T.gold, marginBottom:'4px' }}>
                      {customTotal.toLocaleString()}
                      <span style={{ fontSize:'0.8rem', color: T.taupe,
                        fontFamily:'Tajawal', marginRight:'4px' }}>
                        {lang==='ar'?'ر.س':'SAR'}
                      </span>
                    </div>
                    <div style={{ fontSize:'0.75rem', color: T.taupe,
                      fontFamily:'Tajawal', marginBottom:'14px' }}>
                      {vatEnabled
                  ? tx(lang,'الإجمالي شامل VAT','Total incl. VAT')
                  : tx(lang,'الإجمالي','Total')}
                    </div>
                    <button className="btn-primary" onClick={() => setShowForm(true)}>
                      {tx(lang,'إتمام الحجز ←','Complete Booking →')}
                    </button>
                  </div>
                )}
              </div>

              {/* Desktop sidebar for custom tab */}
              {!isMobile && (
                <div style={{ width:'300px', flexShrink:0, position:'sticky', top:'20px' }}>
                  <SummaryPanel lang={lang} pkg={basePkg} addonLines={addonLines} promo={promo}
                    subtotal={customSubtotal} vat={customVat} total={customTotal} vatEnabled={vatEnabled}
                    grossSubtotal={customGrossSubtotal}
                    applied={appliedDiscount}
                    onApplyDiscount={setAppliedDiscount}
                    onClearDiscount={() => setAppliedDiscount(null)}
                    onBook={() => setShowForm(true)} />
                </div>
              )}
            </div>
          </>)} {/* end custom tab */}

        </div>
      </section>

      {/* ── ADD-ONS ── */}
      <section style={{ padding: isMobile?'36px 0':'48px 0',
        background:`linear-gradient(180deg, ${T.ivory}, ${T.pearl})` }}>
        <div style={{ maxWidth:'860px', margin:'0 auto', padding:'0 20px' }}>
          <div className="ornament">
            <span>{tx(lang,'خدمات إضافية','ADD-ON SERVICES')}</span>
          </div>
          <div style={{ textAlign:'center', marginBottom:'28px' }}>
            <h2 style={{ fontFamily:"'Amiri',serif",
              fontSize:'clamp(1.2rem,3vw,1.7rem)', color: T.coffee, margin:0 }}>
              {tx(lang,'خصّصي تجربتكِ','Personalise Your Experience')}
            </h2>
          </div>

          <div style={{ display:'flex', flexDirection:'column', gap:'10px' }}>
            {visibleAddons.map(a => (
              <AddonRow key={a.id} addon={a} lang={lang}
                active={activeAddons.has(a.id)}
                qty={hourQtys[a.id] ?? 0}
                onToggle={() => toggleAddon(a.id)}
                onQtyChange={q => setHourQty(a.id, q)} />
            ))}
          </div>

          {/* Mobile book button */}
          {isMobile && pkg && (
            <div style={{ marginTop:'28px', padding:'20px', background:T.cream,
              borderRadius:'14px', textAlign:'center' }}>
              {activeTab === 'packages' && (
                <MobileDiscount lang={lang} grossSubtotal={grossSubtotal}
                  subtotal={subtotal} applied={appliedDiscount}
                  onApply={setAppliedDiscount} onClear={() => setAppliedDiscount(null)} />
              )}
              <div style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'1.6rem',
                color: T.gold, marginBottom:'4px' }}>
                {activeTotal.toLocaleString()}
                <span style={{ fontSize:'0.8rem', color: T.taupe,
                  fontFamily:'Tajawal', marginRight:'4px' }}>
                  {lang==='ar'?'ر.س':'SAR'}
                </span>
              </div>
              <div style={{ fontSize:'0.75rem', color: T.taupe,
                fontFamily:'Tajawal', marginBottom:'14px' }}>
                {vatEnabled
                  ? tx(lang,'الإجمالي شامل VAT','Total incl. VAT')
                  : tx(lang,'الإجمالي','Total')}
              </div>
              <button className="btn-primary" onClick={() => setShowForm(true)}>
                {tx(lang,'إتمام الحجز ←','Complete Booking →')}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* ── Social proof & objection handling (audit append, 2026-05) ──
          Per audit §6.6 — testimonials and FAQ at the bottom of the
          decision page address the two biggest conversion-blockers a
          boutique studio faces: "is this real?" and "what about X?". */}
      <section style={{ padding: '56px 20px 24px 20px' }}>
        <Testimonials />
      </section>
      <section style={{ padding: '24px 20px 64px 20px' }}>
        <FAQ />
      </section>

      {/* ── FOOTER ── shared SiteFooter, consistent with the other public pages */}
      <SiteFooter lang={lang} />

      {/* ── STICKY BOTTOM BAR (mobile) ── */}
      {isMobile && (
        <div id="sticky-bar" className={stickyShow && !showForm ? 'show' : ''}>
          <div style={{ maxWidth:'1140px', margin:'0 auto', padding:'12px 20px',
            display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <div>
              <p style={{ fontSize:'0.68rem', color:'rgba(201,179,147,0.5)',
                fontFamily:'Tajawal', letterSpacing:'0.06em' }}>
                {vatEnabled
                  ? tx(lang,'الإجمالي شامل الضريبة','Total incl. VAT')
                  : tx(lang,'الإجمالي','Total')}
              </p>
              <p style={{ fontFamily:"'Cormorant Garamond',serif", fontSize:'1.4rem',
                color: T.gold, lineHeight:1, marginTop:'2px' }}>
                {activeTotal.toLocaleString()} <span style={{ fontSize:'0.7rem',
                  color:'rgba(201,179,147,0.6)', fontFamily:'Tajawal' }}>
                  {lang==='ar'?'ر.س':'SAR'}
                </span>
              </p>
            </div>
            <button onClick={() => setShowForm(true)}
              style={{ background: T.ctaBg, border:`1.5px solid ${T.ctaBorder}`,
                color: T.ctaText, fontFamily:'Tajawal,sans-serif', fontSize:'0.9rem',
                fontWeight: 600, letterSpacing:'0.04em',
                padding:'10px 26px', borderRadius:'8px', cursor:'pointer',
                boxShadow:'0 2px 12px rgba(0,0,0,0.35)',
                transition:'all 0.2s' }}>
              {tx(lang,'إتمام الحجز','Book Now')}
            </button>
          </div>
        </div>
      )}

      {/* ── WHATSAPP FLOAT ── */}
      <a className="wa-float" href="https://wa.me/966548323496" target="_blank" rel="noreferrer">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="white">
          <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
        </svg>
      </a>

      {/* ── PACKAGE DETAILS MODAL ── */}
      {detailPkg && (
        <PkgDetailsModal lang={lang} pkg={detailPkg} promo={promo}
          selected={selectedPkg === detailPkg.id}
          onSelect={() => selectPackage(detailPkg.id)}
          onClose={() => setDetailPkg(null)} />
      )}

      {/* ── BOOKING FORM MODAL ── */}
      {showForm && (
        <BookingFormModal lang={lang} pkg={activePkg} total={activeTotal} promo={promo}
          activeAddons={activeAddonSet}
          addonLines={addonLines} addTotal={addTotal}
          vatEnabled={vatEnabled} settings={settings}
          appliedDiscount={appliedDiscount}
          noPrint={activeTab === 'packages' && noPrint}
          onClose={() => setShowForm(false)} />
      )}
    </div>
  );
}

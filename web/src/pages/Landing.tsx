import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Cable, Droplets, Factory, Layers, LogIn, MapPin, Menu, Phone, Recycle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Eyebrow, LogoMark, Reveal, Wordmark } from "@/components/brand";
import { buttonVariants } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { COMPANY } from "@/lib/company";
import { MEDIA } from "@/lib/media";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "#about", label: "About" },
  { href: "#products", label: "Products" },
  { href: "#founders", label: "Founders" },
  { href: "#contact", label: "Contact" },
];

const PRODUCT_ICON = { oil: Droplets, carbon: Layers, steel: Cable } as const;
const PRODUCT_MEDIA = { oil: MEDIA.oil, carbon: MEDIA.carbon, steel: MEDIA.steel } as const;

function SiteHeader() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const portal = user ? { to: "/dashboard", label: "Open portal" } : { to: "/login", label: "Portal login" };

  return (
    <header className="fixed inset-x-0 top-0 z-40 px-3 pt-3 sm:px-5">
      <div
        className={cn(
          "mx-auto flex h-16 max-w-6xl items-center justify-between rounded-full px-3 pl-4 transition-[background-color,box-shadow,border-color] duration-300",
          scrolled ? "glass" : "border border-white/15 bg-navy-deep/30 backdrop-blur-md",
        )}
      >
        <a href="#top" className="focus-ring rounded-full" aria-label="Harit Mangal Industries, back to top">
          <Wordmark light={!scrolled} />
        </a>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((n) => (
            <a
              key={n.href}
              href={n.href}
              className={cn(
                "focus-ring rounded-full px-4 py-2.5 text-sm font-semibold transition-colors",
                scrolled ? "text-muted hover:bg-white/70 hover:text-ink" : "text-white/85 hover:bg-white/10 hover:text-white",
              )}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <Link to={portal.to} className={cn(buttonVariants({ variant: scrolled ? "dark" : "light", size: "md" }), "hidden sm:inline-flex")}>
            <LogIn aria-hidden />
            {portal.label}
          </Link>
          <button
            type="button"
            className={cn(
              "focus-ring grid size-11 place-items-center rounded-full md:hidden",
              scrolled ? "text-ink hover:bg-white/70" : "text-white hover:bg-white/10",
            )}
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X aria-hidden /> : <Menu aria-hidden />}
          </button>
        </div>
      </div>
      <AnimatePresence>
        {open && (
          <motion.nav
            id="mobile-nav"
            aria-label="Main"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8, transition: { duration: 0.15 } }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="glass mx-auto mt-2 flex max-w-6xl flex-col gap-1 rounded-3xl p-2 md:hidden"
          >
            {NAV.map((n) => (
              <a
                key={n.href}
                href={n.href}
                onClick={() => setOpen(false)}
                className="focus-ring rounded-2xl px-4 py-3 text-base font-semibold text-ink hover:bg-white/70"
              >
                {n.label}
              </a>
            ))}
            <Link to={portal.to} className={cn(buttonVariants({ variant: "dark", size: "lg" }), "mt-1")}>
              <LogIn aria-hidden />
              {portal.label}
            </Link>
          </motion.nav>
        )}
      </AnimatePresence>
    </header>
  );
}

function Hero() {
  return (
    <section id="top" className="relative isolate overflow-hidden bg-navy-deep text-white">
      <img
        src={MEDIA.heroTyres.src(1800)}
        srcSet={`${MEDIA.heroTyres.src(900)} 900w, ${MEDIA.heroTyres.src(1800)} 1800w`}
        sizes="100vw"
        alt=""
        fetchPriority="high"
        className="absolute inset-0 -z-20 size-full object-cover opacity-45"
      />
      <div aria-hidden className="absolute inset-0 -z-10 bg-[linear-gradient(105deg,#0a1120_20%,rgb(10_17_32/0.82)_55%,rgb(19_34_56/0.55))]" />
      <div aria-hidden className="absolute -bottom-40 -left-40 -z-10 size-[36rem] rounded-full bg-brand/25 blur-3xl" />

      <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-36 sm:pb-24 sm:pt-40 lg:grid-cols-[1.25fr_1fr] lg:pb-28">
        <div>
          <motion.p
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
            className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-bold uppercase tracking-[0.14em] text-brand-soft backdrop-blur"
          >
            <Recycle aria-hidden className="size-4" />
            {COMPANY.tagline}
          </motion.p>
          <motion.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.08 }}
            className="mt-6 text-balance text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl"
          >
            Waste tyres, turned into <span className="text-brand">valuable resources</span>.
          </motion.h1>
          <motion.p
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.16 }}
            className="mt-6 max-w-xl text-pretty text-lg leading-relaxed text-white/80"
          >
            {COMPANY.intro}
          </motion.p>
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.24 }}
            className="mt-9 flex flex-wrap gap-3"
          >
            <a href="#products" className={buttonVariants({ variant: "primary", size: "lg" })}>
              Explore our products
              <ArrowRight aria-hidden />
            </a>
            <Link to="/login" className={buttonVariants({ variant: "outlineLight", size: "lg" })}>
              Portal login / Register
            </Link>
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.2 }}
          className="relative mx-auto w-full max-w-sm rounded-[2rem] border border-white/15 bg-white/[0.07] p-7 text-center shadow-pop backdrop-blur-xl"
        >
          <LogoMark className="mx-auto size-28 ring-4 ring-white/15" />
          <p className="mt-6 text-lg font-extrabold tracking-wide">HARIT MANGAL INDUSTRIES</p>
          <p className="mt-2 text-xs font-bold uppercase tracking-[0.16em] text-amber">{COMPANY.plant}</p>
          <p className="mt-5 inline-flex items-center gap-1.5 text-sm text-white/75">
            <MapPin aria-hidden className="size-4 text-brand" />
            {COMPANY.location}
          </p>
          <ul className="mt-6 grid grid-cols-3 gap-2 text-xs font-semibold text-white/85">
            {COMPANY.products.map((p) => {
              const Icon = PRODUCT_ICON[p.key];
              return (
                <li key={p.key} className="flex flex-col items-center gap-1.5 rounded-2xl bg-white/[0.06] px-2 py-3">
                  <Icon aria-hidden className="size-5 text-brand" />
                  {p.name.replace("Recovered ", "")}
                </li>
              );
            })}
          </ul>
        </motion.div>
      </div>
    </section>
  );
}

function Story() {
  return (
    <section id="about" className="scroll-mt-24 px-5 py-20 sm:py-28">
      <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2 lg:gap-16">
        <Reveal>
          <Eyebrow>{COMPANY.story.eyebrow}</Eyebrow>
          <h2 className="mt-4 text-balance text-3xl font-extrabold tracking-tight text-navy sm:text-4xl">
            {COMPANY.story.title}
          </h2>
          <div className="mt-6 space-y-4 text-base leading-relaxed text-muted sm:text-lg">
            {COMPANY.story.paragraphs.map((p) => (
              <p key={p.slice(0, 24)}>{p}</p>
            ))}
          </div>
        </Reveal>
        <Reveal delay={0.1} className="relative">
          <div className="relative overflow-hidden rounded-[2rem] shadow-pop">
            <img
              src={MEDIA.storyTyres.src(1000)}
              alt={MEDIA.storyTyres.alt}
              loading="lazy"
              width={1000}
              height={1100}
              className="aspect-[10/11] w-full object-cover grayscale-[35%]"
            />
            <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-navy-deep/85 via-navy-deep/10 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-7 text-white">
              <span className="grid size-12 place-items-center rounded-2xl bg-brand/90 shadow-lift">
                <Factory aria-hidden className="size-6" />
              </span>
              <p className="mt-4 text-2xl font-extrabold tracking-tight">{COMPANY.story.panelTitle}</p>
              <p className="mt-1.5 max-w-sm text-white/80">{COMPANY.story.panelText}</p>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function Products() {
  return (
    <section id="products" className="scroll-mt-24 px-5 pb-20 sm:pb-28">
      <div className="mx-auto max-w-6xl">
        <Reveal className="max-w-2xl">
          <Eyebrow>What we recover</Eyebrow>
          <h2 className="mt-4 text-balance text-3xl font-extrabold tracking-tight text-navy sm:text-4xl">
            Our products
          </h2>
          <p className="mt-4 text-lg text-muted">Every waste tyre we process is broken down into resources industry can use again.</p>
        </Reveal>
        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {COMPANY.products.map((p, i) => {
            const Icon = PRODUCT_ICON[p.key];
            const media = PRODUCT_MEDIA[p.key];
            return (
              <Reveal key={p.key} delay={i * 0.08}>
                <article className="glass group h-full overflow-hidden rounded-[1.75rem]">
                  <div className="relative h-48 overflow-hidden">
                    <img
                      src={media.src(800)}
                      alt={media.alt}
                      loading="lazy"
                      width={800}
                      height={480}
                      className="size-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                    />
                    <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-navy-deep/50 to-transparent" />
                    <span className="absolute bottom-4 left-4 grid size-12 place-items-center rounded-2xl bg-white text-brand-ink shadow-lift">
                      <Icon aria-hidden className="size-6" />
                    </span>
                  </div>
                  <div className="p-6">
                    <h3 className="text-xl font-extrabold tracking-tight text-navy">{p.name}</h3>
                    <p className="mt-2.5 leading-relaxed text-muted">{p.text}</p>
                  </div>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function Founders() {
  return (
    <section id="founders" className="scroll-mt-24 bg-navy px-5 py-20 text-white sm:py-28">
      <div className="mx-auto max-w-6xl">
        <Reveal className="mx-auto max-w-2xl text-center">
          <Eyebrow light>Leadership</Eyebrow>
          <h2 className="mt-4 text-balance text-3xl font-extrabold tracking-tight sm:text-4xl">Meet the founders</h2>
          <p className="mt-4 text-lg text-white/75">
            Brothers who spent years in Gwalior&rsquo;s tyre trade through MRF dealerships before building Harit Mangal.
          </p>
        </Reveal>
        <div className="mx-auto mt-14 grid max-w-4xl gap-6 sm:grid-cols-2">
          {COMPANY.founders.map((f, i) => (
            <Reveal key={f.name} delay={i * 0.1}>
              <article className="group overflow-hidden rounded-[2rem] border border-white/10 bg-white/[0.05] shadow-pop">
                <div className="relative overflow-hidden">
                  <picture>
                    <source srcSet={f.photo} type="image/webp" />
                    <img
                      src={f.fallback}
                      alt={`${f.name}, ${f.role} of Harit Mangal Industries`}
                      loading="lazy"
                      width={413}
                      height={592}
                      className="aspect-[4/5] w-full object-cover object-top transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                    />
                  </picture>
                  <div aria-hidden className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-navy/90 to-transparent" />
                </div>
                <div className="flex flex-wrap items-end justify-between gap-4 p-6">
                  <div>
                    <h3 className="text-2xl font-extrabold tracking-tight">{f.name}</h3>
                    <p className="mt-1 text-sm font-bold uppercase tracking-[0.14em] text-amber">{f.role}</p>
                    <p className="mt-3 inline-flex items-center gap-1.5 text-sm text-white/75">
                      <MapPin aria-hidden className="size-4 text-brand" />
                      {f.area}
                    </p>
                  </div>
                  <a
                    href={`tel:${f.tel}`}
                    className={buttonVariants({ variant: "outlineLight", size: "md" })}
                    aria-label={`Call ${f.name} on ${f.phone}`}
                  >
                    <Phone aria-hidden />
                    {f.phone}
                  </a>
                </div>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

function CallToAction() {
  return (
    <section id="contact" className="scroll-mt-24 px-5 py-20 sm:py-28">
      <Reveal className="relative mx-auto max-w-6xl overflow-hidden rounded-[2.25rem] bg-navy-deep text-white shadow-pop">
        <img src={MEDIA.plant.src(1600)} alt="" loading="lazy" className="absolute inset-0 size-full object-cover opacity-30" />
        <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-navy-deep via-navy-deep/85 to-brand-strong/50" />
        <div className="relative grid gap-10 p-8 sm:p-12 lg:grid-cols-[1.4fr_1fr] lg:items-center lg:p-16">
          <div>
            <h2 className="text-balance text-3xl font-extrabold tracking-tight sm:text-4xl">{COMPANY.cta.title}</h2>
            <p className="mt-4 max-w-xl text-lg text-white/80">{COMPANY.cta.text}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="#products" className={buttonVariants({ variant: "light", size: "lg" })}>
                Explore our products
              </a>
              <Link to="/login" className={buttonVariants({ variant: "primary", size: "lg" })}>
                Proceed to portal login / register
                <ArrowRight aria-hidden />
              </Link>
            </div>
          </div>
          <address className="rounded-3xl border border-white/15 bg-white/[0.07] p-6 not-italic backdrop-blur">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-soft">Visit or call</p>
            <p className="mt-3 inline-flex items-start gap-2 font-semibold">
              <MapPin aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
              {COMPANY.plant}, {COMPANY.location}
            </p>
            <ul className="mt-4 space-y-2">
              {COMPANY.founders.map((f) => (
                <li key={f.tel}>
                  <a href={`tel:${f.tel}`} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-lg text-white/85 hover:text-white">
                    <Phone aria-hidden className="size-4 text-brand" />
                    {f.name} · {f.phone}
                  </a>
                </li>
              ))}
            </ul>
          </address>
        </div>
      </Reveal>
    </section>
  );
}

function SiteFooter() {
  return (
    <footer className="border-t border-line px-5 py-10">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 sm:flex-row sm:items-center">
        <Wordmark />
        <p className="text-sm text-faint">{COMPANY.copyright}</p>
      </div>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="mesh min-h-dvh overflow-x-clip">
      <a
        href="#about"
        className="sr-only z-50 rounded-full bg-white px-4 py-2 font-semibold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>
      <SiteHeader />
      <main>
        <Hero />
        <Story />
        <Products />
        <Founders />
        <CallToAction />
      </main>
      <SiteFooter />
    </div>
  );
}

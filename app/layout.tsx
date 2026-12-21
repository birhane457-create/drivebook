import type { Metadata, Viewport } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";
import { Providers } from "@/components/Providers";
import {
  normalizeHostname,
  classifyPlatformHost,
  TRADIE_ROOT_DOMAIN,
} from "@/lib/utils/host-classification";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-plus-jakarta-sans",
});

const MARKETPLACE_BASE_URL = process.env.NEXTAUTH_URL || "https://drivebook.com.au";
const TRADIE_BASE_URL = `https://${TRADIE_ROOT_DOMAIN}`;

/**
 * Host-aware canonical base for metadata, JSON-LD and RSS links.
 *
 * MARKETPLACE_ROOT keeps the existing NEXTAUTH_URL-derived base byte-for-byte.
 * TRADIE_ROOT resolves to the tradie origin so the landing's canonical, OG url
 * and structured-data urls are self-canonical on drivebook.au — never mixed
 * with marketplace URLs, and never applied on custom/tenant hosts (those keep
 * their own WLA-013 tenant metadata path and receive no platform scripts).
 */
function canonicalBaseForHost(hostname: string): string {
  const cls = classifyPlatformHost(hostname);
  if (cls === "TRADIE_ROOT") return TRADIE_BASE_URL;
  return MARKETPLACE_BASE_URL;
}

export async function generateMetadata(): Promise<Metadata> {
  const headersList = headers();
  const hostname = normalizeHostname(headersList.get("host") ?? "");
  const isTradieHost = classifyPlatformHost(hostname) === "TRADIE_ROOT";
  const base = canonicalBaseForHost(hostname);

  const title = isTradieHost
    ? "DriveBook for Tradies — Job Booking & Business Management Software"
    : "DriveBook – Book Driving Lessons in Australia";
  const description = isTradieHost
    ? "Online job booking, quotes, reminders, receipts and an AI phone receptionist for Australian trade and service businesses."
    : "Find approved local driving instructors near you. Book online or by phone 24/7. Flexible lesson packages, transparent pricing, instant SMS confirmation. Manual & Automatic available.";

  return {
    metadataBase: new URL(base),
    title: isTradieHost
      ? { default: title, template: "%s | DriveBook for Tradies" }
      : { default: title, template: "%s | DriveBook" },
    icons: {
      icon: [
        { url: "/favicon.svg", type: "image/svg+xml" },
        { url: "/favicon.ico", sizes: "any" },
      ],
      apple: "/favicon.svg",
    },
    description,
    keywords: isTradieHost
      ? [
          "trade business software",
          "job booking software",
          "plumber booking system",
          "electrician scheduling software",
          "AI phone receptionist",
          " quoting software Australia",
          "SaaS booking platform",
        ]
      : [
          "driving lessons",
          "driving instructor",
          "book driving lessons",
          "learner driver",
          "driving school",
          "driving instructor near me",
          "manual driving lessons",
          "automatic driving lessons",
          "test preparation",
          "PDA test",
          "Australia driving school",
          "AI receptionist for driving schools",
          "AI phone receptionist",
          "voice AI booking",
          "driving school management software",
          "AI answering service Australia",
          "driving instructor CRM",
          "automated booking system",
        ],
    authors: [{ name: "DriveBook", url: base }],
    creator: "DriveBook",
    publisher: "DriveBook",
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-snippet": -1,
        "max-image-preview": "large",
        "max-video-preview": -1,
      },
    },
    openGraph: {
      type: "website",
      locale: "en_AU",
      url: base,
      siteName: isTradieHost ? "DriveBook for Tradies" : "DriveBook",
      title,
      description: isTradieHost
        ? "Job booking, quotes and an AI phone receptionist for Australian trade businesses."
        : "Find approved local driving instructors near you. Flexible packages, transparent pricing.",
      images: [
        {
          url: "/og-image.png",
          width: 1200,
          height: 630,
          alt: isTradieHost ? "DriveBook for Tradies" : "DriveBook – Book Driving Lessons Online",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: isTradieHost
        ? "Job booking, quotes and an AI phone receptionist for Australian trade businesses."
        : "Find approved local driving instructors near you. Book online or by phone 24/7.",
      images: ["/og-image.png"],
    },
    alternates: { canonical: base },
    category: isTradieHost ? "business software" : "education",
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  themeColor: "#2563eb",
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const headersList = headers();
  const hostname = normalizeHostname(headersList.get("host") ?? "");
  const hostClass = classifyPlatformHost(hostname);
  // Platform scripts render on BOTH first-party roots; tenant/custom and
  // unsupported hosts are excluded exactly as before (WLA-013).
  const showPlatformScripts =
    hostClass === "MARKETPLACE_ROOT" ||
    hostClass === "LOCALHOST" ||
    hostClass === "VERCEL" ||
    hostClass === "TRADIE_ROOT";
  const base = canonicalBaseForHost(hostname);
  const isTradieHost = hostClass === "TRADIE_ROOT";

  return (
    <html lang="en">
      <head>
        {showPlatformScripts && (
          <>
            {!isTradieHost && (
              <link rel="alternate" type="application/rss+xml" title="DriveBook Blog" href={`${base}/rss.xml`} />
            )}
            <script
              type="application/ld+json"
              dangerouslySetInnerHTML={{
                __html: JSON.stringify({
                  "@context": "https://schema.org",
                  "@type": "Organization",
                  name: "DriveBook",
                  url: base,
                  logo: `${base}/logo.png`,
                  description: isTradieHost
                    ? "DriveBook provides booking and business management software for Australian trade and service businesses, with a built-in AI phone receptionist."
                    : "DriveBook is Australian driving school management software with a built-in AI phone receptionist. The AI answers calls 24/7, books lessons, sends SMS confirmations, and handles cancellations — while instructors are teaching.",
                  areaServed: { "@type": "Country", name: "Australia" },
                  contactPoint: {
                    "@type": "ContactPoint",
                    contactType: "customer support",
                    availableLanguage: "English",
                    url: `${base}/contact`,
                  },
                  ...(isTradieHost
                    ? {}
                    : {
                        hasOfferCatalog: {
                          "@type": "OfferCatalog",
                          name: "DriveBook Platform Features",
                          itemListElement: [
                            {
                              "@type": "Offer",
                              name: "AI Phone Receptionist",
                              description:
                                "AI voice agent that answers calls 24/7, checks live availability, books driving lessons, and sends SMS confirmations automatically.",
                              url: `${base}/features/ai-receptionist`,
                            },
                            {
                              "@type": "Offer",
                              name: "Online Booking System",
                              description:
                                "Students book lessons directly from instructor profiles with real-time availability.",
                              url: `${base}/features/online-booking`,
                            },
                          ],
                        },
                      }),
                }),
              }}
            />
            {!isTradieHost && (
              <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                  __html: JSON.stringify({
                    "@context": "https://schema.org",
                    "@type": "WebSite",
                    name: "DriveBook",
                    url: base,
                    potentialAction: {
                      "@type": "SearchAction",
                      target: {
                        "@type": "EntryPoint",
                        urlTemplate: `${base}/book?location={search_term_string}`,
                      },
                      "query-input": "required name=search_term_string",
                    },
                  }),
                }}
              />
            )}
            <script async src="https://www.googletagmanager.com/gtag/js?id=AW-18353082328" />
            <script
              dangerouslySetInnerHTML={{
                __html: `
                  window.dataLayer = window.dataLayer || [];
                  function gtag(){dataLayer.push(arguments);}
                  gtag('js', new Date());
                  gtag('config', 'AW-18353082328');
                `,
              }}
            />
          </>
        )}
      </head>
      <body className={`${inter.variable} ${plusJakartaSans.variable} ${inter.className}`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

/**
 * Company content for the public site, taken from the About Us section of the
 * old frontend (frontend/biz-dashboard.js). Change wording here, not in the pages.
 */
export const COMPANY = {
  name: "Harit Mangal Industries",
  tagline: "Tyre Pyrolysis & Resource Recovery",
  plant: "Tyre Pyrolysis & Resource Recovery Plant",
  location: "Antri, Gwalior, Madhya Pradesh",
  intro:
    "Harit Mangal Industries is a tyre recycling and pyrolysis enterprise based in Antri, Gwalior, Madhya Pradesh. We transform waste tyres into valuable recovered resources including pyrolysis oil, carbon black, and steel wire.",
  story: {
    eyebrow: "Our story",
    title: "From tyre trade to tyre recycling",
    paragraphs: [
      "Harit Mangal was founded by brothers Dheeraj Chopra and Rakesh Chopra. Before entering recycling, both brothers built their businesses in Gwalior's tyre trade through MRF dealerships.",
      "Dheeraj operates in Achleshwar, Gwalior, while Rakesh operates in Transport Nagar, Gwalior. Their years of hands-on experience with tyres, customers, suppliers, and the tyre market naturally led them toward recycling and resource recovery.",
      "Harit Mangal grew from that experience, combining practical tyre-industry knowledge with modern recycling operations.",
    ],
    panelTitle: "Industrial Circular Economy",
    panelText: "From Tyre Distribution to Sustainable High-Efficiency Pyrolysis",
  },
  products: [
    {
      key: "oil",
      name: "Pyrolysis Oil",
      text: "High-calorific recovered fuel oil extracted from tyre processing for industrial heating, kilns, and energy applications.",
    },
    {
      key: "carbon",
      name: "Carbon Black",
      text: "High-grade recovered carbon black used in rubber compounding, masterbatches, and industrial manufacturing.",
    },
    {
      key: "steel",
      name: "Recovered Steel Wire",
      text: "High-tensile recovered steel wire extracted from tyre radial reinforcement for steel re-melting and manufacturing.",
    },
  ],
  founders: [
    {
      name: "Dheeraj Chopra",
      role: "Co-Founder",
      area: "Achleshwar, Gwalior",
      phone: "+91 98273 47847",
      tel: "+919827347847",
      photo: "/assets/dheeraj_chopra.webp",
      fallback: "/assets/dheeraj_chopra.png",
    },
    {
      name: "Rakesh Chopra",
      role: "Co-Founder",
      area: "Transport Nagar, Gwalior",
      phone: "+91 99263 08444",
      tel: "+919926308444",
      photo: "/assets/rakesh_chopra.webp",
      fallback: "/assets/rakesh_chopra.png",
    },
  ],
  cta: {
    title: "Turning Waste Into Value. Building A Better Tomorrow.",
    text: "We are committed to responsible recycling, resource recovery, and a greener future.",
  },
  copyright: "© 2026 Harit Mangal Industries. All rights reserved.",
} as const;

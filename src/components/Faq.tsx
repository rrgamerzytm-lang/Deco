import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

export const FAQS = [
  {
    q: "Where do the products come from?",
    a: "The catalogue mirrors Discord's own shop, read from itemshop.gg. Names, images and recorded prices are refreshed automatically, and each page shows when the data was last updated.",
  },
  {
    q: "Why can't I add some items to my cart?",
    a: "Items that Discord sells only for Orbs, items that have left the shop and sold-out items can be viewed but not purchased here unless the store has set a price for them.",
  },
  {
    q: "How do I pay?",
    a: "Checkout supports USDT, Bitcoin, Ethereum and other cryptocurrencies. Payments are currently in test mode: no real funds are requested or accepted, and the payment screens use simulated data.",
  },
  {
    q: "Will you ever ask for my wallet keys or Discord password?",
    a: "No. We never ask for private keys, seed phrases or your Discord password. If anyone does, it isn't us.",
  },
  {
    q: "How do I follow my order?",
    a: "Every order has a status page showing each stage from Order Received to Completed. You can find all your orders in your account.",
  },
  {
    q: "What if something goes wrong?",
    a: "Open a support request and mention your order number. You'll get a reference to track the reply, and failed orders are marked Failed / Refunded.",
  },
] as const;

export function Faq() {
  return (
    <Accordion type="single" collapsible className="glass rounded-2xl px-5">
      {FAQS.map((item, i) => (
        <AccordionItem key={item.q} value={`faq-${i}`} className="border-border">
          <AccordionTrigger className="text-left font-display text-base font-semibold">{item.q}</AccordionTrigger>
          <AccordionContent className="text-sm leading-relaxed text-muted-foreground">{item.a}</AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

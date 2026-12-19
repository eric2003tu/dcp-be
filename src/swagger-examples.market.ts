/** Examples of the market: products of the cooperatives, buyers and requests to buy. */
const COOP = 'abahuzamugambi';

const input = {
  product: 'Maize',
  grade: 'Grade A, dried',
  category: 'Agriculture',
  unit: 'kg',
  quantity: 4000,
  minimumOrder: 100,
  price: 420,
  availableFrom: '2026-12-19',
  availableUntil: '2027-01-31',
  location: 'Nyagatare, Rwimiyaga sector, cooperative store',
  description: 'Sorted and dried to 13% moisture, in bags of 50 kg.',
};
const offer = {
  ...input,
  id: 'MP-2026-001',
  cooperativeId: COOP,
  cooperative: 'Koperative Twisungane',
  district: 'Nyagatare',
  status: 'On the market',
  publishedAt: '2026-12-19T08:00:00.000Z',
  publishedBy: 'Jean Claude Mugisha',
};
const contact = {
  name: 'Diane Umutoni',
  email: 'diane@example.rw',
  phone: '0788 123 456',
  kind: 'Business or trader',
  organisation: 'Umutoni Foods Ltd',
  district: 'Gasabo',
};
const buyer = { id: '5b0c6a0e-6a37-4c1b-9f55-0c8f3b1f7a21', ...contact };
const account = { ...buyer, createdAt: '2026-12-19T09:00:00.000Z' };
const challenge = 'q3Jw0mYv1sGk7cTz4xBn8rLd2hPf6uAe';
const wanted = {
  offerId: offer.id,
  quantity: 500,
  wantedBy: '2026-12-28',
  delivery: 'Pick up at the cooperative',
  deliveryPlace: '',
  message: 'Can we pay by bank transfer?',
};

export const MARKET_EXAMPLES = {
  ProductOffer: offer,
  SaveProductOffer: input,
  Buyer: account,
  BuyerSignUp: { ...contact, password: 'maize2026' },
  BuyerCodeSent: { challenge, sentTo: 'd•••@example.rw', expiresAt: '2026-12-19T09:10:00.000Z' },
  BuyerCode: { challenge, code: '482913' },
  BuyerSignIn: { email: contact.email, password: 'maize2026' },
  BuyerTokens: { accessToken: 'f0Zp…', expiresIn: 604_800, buyer: account },
  SendPurchaseRequest: wanted,
  PurchaseRequest: {
    ...wanted,
    id: 'BR-0012',
    reference: 'BR-0012',
    cooperativeId: COOP,
    cooperative: offer.cooperative,
    product: 'Maize (Grade A, dried)',
    unit: 'kg',
    price: 420,
    buyer,
    status: 'Accepted',
    sentAt: '2026-12-19T09:30:00.000Z',
    answeredAt: '2026-12-19T14:00:00.000Z',
    answeredBy: offer.publishedBy,
    answer: 'You can collect it any weekday.',
    contactPhone: '0788 000 111',
  },
  AnswerPurchaseRequest: { decision: 'accept', message: 'You can collect it any weekday.', contactPhone: '0788 000 111' },
};

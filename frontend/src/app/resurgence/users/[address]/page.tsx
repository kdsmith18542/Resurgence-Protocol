import { ClientPage } from './ClientPage';

export function generateStaticParams() {
  return [
    // Test wallet and the fresh-hub premint/vesting signer.
    { address: '0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E' },
    { address: '0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911' },
  ];
}

export const dynamicParams = false;

export default function Page() {
  return <ClientPage />;
}

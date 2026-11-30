import { isSwitchAccountCommand } from '../bot.constants';

describe('isSwitchAccountCommand — « Changer de compte »', () => {
  it.each([
    'Changer de compte',
    'changer compte',
    'CHANGER DE PROFIL',
    'autre compte',
    'Mon autre compte !',
    'changer  de   compte.',
    // Copied from the bot's own « répondez *Changer de compte* ».
    '*Changer de compte*',
    'chângér de compte',
  ])('accepts « %s »', (text) => {
    expect(isSwitchAccountCommand(text)).toBe(true);
  });

  it.each([
    // « compte » alone means « sign me up » (CMD_ACCOUNT).
    'compte',
    'menu',
    'je veux changer de compte bancaire pour le paiement',
    'comment changer de compte ?',
  ])('leaves « %s » to the rest of the bot', (text) => {
    expect(isSwitchAccountCommand(text)).toBe(false);
  });
});

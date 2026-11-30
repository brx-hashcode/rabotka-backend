import { BadRequestException } from '@nestjs/common';
import { parseXafList } from '../payment-request-public.controller';

describe('parseXafList', () => {
  it('reads a comma list or a repeated parameter', () => {
    expect(parseXafList('100, 2500')).toEqual([100, 2500]);
    expect(parseXafList(['100', '2500,0'])).toEqual([100, 2500, 0]);
  });

  it('refuses nothing, too many, or a price that is not one', () => {
    expect(() => parseXafList(undefined)).toThrow(BadRequestException);
    expect(() => parseXafList(Array(51).fill('1').join(','))).toThrow(
      BadRequestException,
    );
    expect(() => parseXafList('abc')).toThrow(BadRequestException);
    expect(() => parseXafList('-5')).toThrow(BadRequestException);
  });
});

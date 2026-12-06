import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import {
  illustratedAvatarOptions,
  illustratedAvatarSvg,
  isIllustratedAvatar,
} from './illustrated-avatar';

/**
 * The illustrated-avatar builder's public half: the choices, and the drawing
 * for a choice. Public because an <img> cannot send a token, and nothing here
 * is anyone's data — only shapes and colours.
 */
@ApiTags('Avatars')
@Controller('public/avatars/illustrated')
export class IllustratedAvatarController {
  @Public()
  @Get('options')
  @ApiOperation({ summary: 'The hair, skin tones and backgrounds on offer' })
  options() {
    return illustratedAvatarOptions();
  }

  @Public()
  @Get('preview')
  @Header('Content-Type', 'image/svg+xml')
  @Header('Cache-Control', 'public, max-age=86400, immutable')
  @ApiOperation({
    summary: 'An illustrated avatar as SVG (?hair=afro&skin=2&background=5)',
  })
  @ApiResponse({ status: 400, description: 'Not a choice on offer' })
  preview(
    @Query('hair') hair?: string,
    @Query('skin') skin?: string,
    @Query('background') background?: string,
  ): string {
    const choice = {
      hair,
      skin: Number(skin),
      background: Number(background),
    };
    if (!isIllustratedAvatar(choice)) {
      throw new BadRequestException('Avatar inconnu');
    }
    return illustratedAvatarSvg(choice);
  }
}

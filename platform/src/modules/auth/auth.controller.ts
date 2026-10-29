import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ok } from '../../common/http';
import { Auth, Public } from './auth.guard';
import { AuthService, Principal } from './auth.service';

@Controller('admin/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Same answer as the current app's login (the frontend reads the tokens at the top level, not under data) */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: { userName?: string; password?: string; company?: string }) {
    const tokens = await this.auth.login(body || {});
    return { ...tokens, message: 'Login successful', status: true };
  }

  @Get('me')
  me(@Auth() who: Principal) {
    return ok('Current user', { id: who.userId, userName: who.userName, name: who.name, roles: who.roles, permissions: who.permissions, superAdmin: who.superAdmin });
  }
}

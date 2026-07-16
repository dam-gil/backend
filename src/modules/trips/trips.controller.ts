import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AddTripItemDto, CreateTripDto, UpdateTripDto } from './dto/trip.dto';
import { TripsService } from './trips.service';

// 실제 경로: /api/v1/trips ...  (모두 인증 필요)
@ApiTags('trips')
@ApiBearerAuth('access-token')
@Controller('trips')
@UseGuards(JwtAuthGuard)
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateTripDto) {
    return this.trips.create(u.id, dto);
  }

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.trips.list(u.id);
  }

  @Get(':id')
  timeline(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.timeline(u.id, BigInt(id));
  }

  @Patch(':id/end')
  end(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.end(u.id, BigInt(id));
  }

  @Put(':id')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTripDto) {
    return this.trips.update(u.id, BigInt(id), dto);
  }

  @Delete(':id')
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.remove(u.id, BigInt(id));
  }

  @Post(':id/items')
  addItem(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AddTripItemDto) {
    return this.trips.addItem(u.id, BigInt(id), dto);
  }

  @Delete(':id/items/:itemId')
  removeItem(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
  ) {
    return this.trips.removeItem(u.id, BigInt(id), BigInt(itemId));
  }
}

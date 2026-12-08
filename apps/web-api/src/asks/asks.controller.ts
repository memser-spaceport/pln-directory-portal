import { Controller, Param } from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { ApiParam, ApiTags } from '@nestjs/swagger';
import { apiAsks } from 'libs/contracts/src/lib/contract-asks';
import { AskService } from './asks.service';
import { ResponseAskWithRelationsDto } from 'libs/contracts/src/schema/ask';

const server = initNestServer(apiAsks);

@ApiTags('Asks')
@Controller()
export class AsksController {
  constructor(private readonly askService: AskService) {}

  @Api(server.route.getAsk)
  @ApiParam({ name: 'uid', type: 'string' })
  findOne(@Param('uid') uid: string): Promise<ResponseAskWithRelationsDto> {
    return this.askService.findOne(uid, {
      team: true,
      project: true,
      closedBy: { select: { uid: true, name: true, image: true } } as any,
    });
  }
}

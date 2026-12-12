import { framedForDesktop } from './wide-frame'
import { mark } from './timing'
import { openEarlySocket } from './early-socket'

mark('script')
if (!framedForDesktop()) {
  openEarlySocket()
  void import('./boot')
}

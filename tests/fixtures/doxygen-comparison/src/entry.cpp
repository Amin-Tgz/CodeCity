#include "control.hpp"
#if AUDIT_FAST
#include "fast.hpp"
#else
#include "slow.hpp"
#endif

#define RUN_FAST() audit::fast()

namespace audit {
void entry(Worker& worker) {
  worker.run();
  choose(7);
  RUN_FAST();
  auto function_address = &helper;
  (void)function_address;
}
}

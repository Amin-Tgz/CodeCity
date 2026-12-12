#pragma once

namespace audit {
struct Base {};
struct Worker : Base {
  void run();
};

void helper();
void choose(int);
void choose(double);
void fast();
}

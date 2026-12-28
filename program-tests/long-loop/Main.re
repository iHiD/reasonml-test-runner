let total = ref(0);
for (i in 1 to 20000) {
  total := total^ + i;
};
print_endline(string_of_int(total^));

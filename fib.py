def fibonacci(n):
    """Generate the first n Fibonacci numbers."""
    fib = [0, 1]
    for i in range(2, n):
        fib.append(fib[i - 1] + fib[i - 2])
    return fib[:n]


def main():
    n = 20
    fib_numbers = fibonacci(n)
    print(f"First {n} Fibonacci numbers:")
    for i, num in enumerate(fib_numbers, start=1):
        print(f"{i:2d}: {num}")


if __name__ == "__main__":
    main()

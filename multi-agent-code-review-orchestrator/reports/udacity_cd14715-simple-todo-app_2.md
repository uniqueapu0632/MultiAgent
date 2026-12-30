# 🔍 Code Review Report

## Summary

| Metric | Value |
|--------|-------|
| **Overall Score** | 42/100 |
| **Files Reviewed** | 1 |
| **Critical Issues** | 7 |
| **High Priority Tests** | 7 |
| **Refactoring Opportunities** | 5 |

## 🎯 Top Recommendations

1. 🚨 **Security**: URGENT: Three SQL injection vulnerabilities in searchTodos(), searchTodosByStatus(), and getTodosByUser() functions. All use direct string interpolation/concatenation without parameterized queries. These allow attackers to execute arbitrary SQL, potentially accessing or modifying all data in the database.
   - Files: src/todo.ts

2. 🚨 **Testing**: ZERO test coverage for the entire module. All 12 exported functions lack test cases. Security vulnerabilities go undetected and no regression testing is possible. Implement comprehensive test suite covering all functions and edge cases.
   - Files: src/todo.ts

3. ⚠️ **Bug Fix**: Type casting error in getTodoById() (line 96): returns 'rows[0] as Todo[]' instead of 'rows[0] as Todo'. This causes runtime type confusion and potential errors when using the returned value.
   - Files: src/todo.ts

4. ⚠️ **Security**: Missing input validation in searchTodosByStatus(). The 'completed' parameter is concatenated directly into SQL without type checking or validation. Add validation before query execution.
   - Files: src/todo.ts

5. ⚠️ **Error Handling**: Insufficient error handling in async database functions. getAllTodos() and other functions lack try-catch blocks, potentially causing unhandled promise rejections.
   - Files: src/todo.ts

## 📁 File Details

### 📄 `src/todo.ts`

**Quality Score:** 42/100 | **Coverage:** ~5%

#### Issues (12)
  - Line 103: `critical` SQL Injection vulnerability in searchTodos(): Direct string interpolation in SQL LIKE query without parameterization or input escaping. Attacker can inject malicious SQL via keyword parameter.
  - Line 112: `critical` SQL Injection vulnerability in searchTodosByStatus(): String concatenation with user input 'completed' parameter without validation or parameterization. Allows arbitrary SQL injection.
  - Line 122: `critical` SQL Injection vulnerability in getTodosByUser(): Template literal with unparameterized userId directly embedded in SQL query. High-risk join query vulnerable to injection attacks.

  *...and 9 more*

#### Test Gaps (10)
  - `validateTodoInput()` (high priority)
  - `validateTodoInput() - empty title branch` (high priority)

  *...and 8 more*

#### Refactoring Opportunities (5)
  - **extract-function**: Extract todo object creation into a separate factory function to reduce createTodo complexity and improve testability
  - **extract-function**: Extract HTML entity mapping into a constant object to clarify intent and reduce repetition

  *...and 3 more*

---

*Generated at 2026-11-28T15:12:05.030Z • Duration: 145275ms*
